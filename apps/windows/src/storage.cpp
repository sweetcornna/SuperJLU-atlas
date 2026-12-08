#include "storage.h"

#include <bcrypt.h>
#include <objbase.h>
#include <wincred.h>

#include <algorithm>
#include <chrono>
#include <cstring>
#include <memory>
#include <thread>

namespace atlas {
namespace {
constexpr wchar_t user[] = L"storage-key";
constexpr std::string_view magic = "JLUT1";
constexpr size_t tag_size = 16;
constexpr size_t prefix = magic.size() + Nonce{}.size();

struct CryptoUnavailable : HostError {};
struct AuthenticationFailed : HostError {};
struct InvalidCredential : HostError {};
constexpr auto auth_tag_mismatch = static_cast<NTSTATUS>(0xc000a002);

#ifdef ATLAS_STORAGE_TESTS
NTSTATUS test_crypto_status{};
unsigned test_crypto_count{};
DWORD test_completion_error{}, test_rearm_error{};
bool test_zero_bytes{};
DWORD test_credential_error{};
std::wstring_view test_interrupt;
#endif

void recovery_checkpoint(std::wstring_view step) {
#ifdef ATLAS_STORAGE_TESTS
    if (test_interrupt == step) {
        test_interrupt = {};
        fail(L"test", L"中断存档恢复");
    }
#else
    (void)step;
#endif
}

void crypto(NTSTATUS status) {
    if (status < 0) throw CryptoUnavailable{{L"crypto",
        L"Windows 加密操作失败（NTSTATUS " + std::to_wstring(static_cast<DWORD>(status)) + L"）"}};
}

template <typename Operation>
auto retry_crypto(Operation operation) {
    for (const auto delay : {20, 40}) {
        try {
            return operation();
        } catch (const CryptoUnavailable&) {
            std::this_thread::sleep_for(std::chrono::milliseconds(delay));
        }
    }
    return operation();
}

void random_bytes(std::span<BYTE> bytes) {
    retry_crypto([&] {
        crypto(BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()),
                               BCRYPT_USE_SYSTEM_PREFERRED_RNG));
    });
}

using Credential = std::unique_ptr<CREDENTIALW, decltype(&CredFree)>;

Credential credential_at(const std::wstring& target) {
    PCREDENTIALW raw = nullptr;
#ifdef ATLAS_STORAGE_TESTS
    if (test_credential_error) SetLastError(test_credential_error);
    const auto read = !test_credential_error && CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &raw);
#else
    const auto read = CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &raw);
#endif
    if (!read) {
        const DWORD error = GetLastError();
        if (error != ERROR_NOT_FOUND)
            throw CryptoUnavailable{{L"crypto", L"读取 Windows 凭据失败（" + std::to_wstring(error) + L"）"}};
    }
    return Credential(raw, CredFree);
}

class KeyHandle {
public:
    explicit KeyHandle(const Key& key) {
#ifdef ATLAS_STORAGE_TESTS
        if (test_crypto_count) {
            --test_crypto_count;
            crypto(test_crypto_status);
        }
#endif
        crypto(BCryptOpenAlgorithmProvider(&algorithm_, BCRYPT_AES_ALGORITHM, nullptr, 0));
        try {
            crypto(BCryptSetProperty(algorithm_, BCRYPT_CHAINING_MODE,
                reinterpret_cast<PUCHAR>(const_cast<wchar_t*>(BCRYPT_CHAIN_MODE_GCM)),
                sizeof(BCRYPT_CHAIN_MODE_GCM), 0));
            crypto(BCryptGenerateSymmetricKey(algorithm_, &key_, nullptr, 0,
                const_cast<PUCHAR>(key.data()), static_cast<ULONG>(key.size()), 0));
        } catch (...) {
            BCryptCloseAlgorithmProvider(algorithm_, 0);
            throw;
        }
    }
    ~KeyHandle() {
        BCryptDestroyKey(key_);
        BCryptCloseAlgorithmProvider(algorithm_, 0);
    }
    KeyHandle(const KeyHandle&) = delete;
    BCRYPT_KEY_HANDLE get() const { return key_; }

private:
    BCRYPT_ALG_HANDLE algorithm_{};
    BCRYPT_KEY_HANDLE key_{};
};

Bytes transform(bool seal, const Key& key, const Nonce& nonce, std::string_view name,
                std::span<const BYTE> input, std::span<BYTE> tag) {
    KeyHandle handle(key);
    std::string aad = "jlu-toolkit:";
    aad.append(name);
    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO info;
    BCRYPT_INIT_AUTH_MODE_INFO(info);
    info.pbNonce = const_cast<PUCHAR>(nonce.data());
    info.cbNonce = static_cast<ULONG>(nonce.size());
    info.pbAuthData = reinterpret_cast<PUCHAR>(aad.data());
    info.cbAuthData = static_cast<ULONG>(aad.size());
    info.pbTag = tag.data();
    info.cbTag = static_cast<ULONG>(tag.size());
    Bytes output(input.size());
    BYTE empty = 0;
    const auto operation = seal ? BCryptEncrypt : BCryptDecrypt;
    ULONG written = 0;
    const auto count = static_cast<ULONG>(input.size());
    const auto status = operation(handle.get(), input.empty() ? &empty : const_cast<PUCHAR>(input.data()),
                                  count, &info, nullptr, 0, output.empty() ? &empty : output.data(),
                                  count, &written, 0);
    if (!seal && status == auth_tag_mismatch)
        throw AuthenticationFailed{{L"crypto", L"加密存档的认证标签不匹配"}};
    crypto(status);
    return output;
}

bool valid_name(std::wstring_view name) {
    return !name.empty() && name.size() <= 64 &&
           name.find_first_not_of(L"abcdefghijklmnopqrstuvwxyz0123456789_-") == name.npos;
}

// Win32 treats names like CON and NUL as devices even with an extension.
bool regular_path_component(std::wstring_view part) {
    if (part.empty() || part == L"." || part == L".." || part.back() == L'.' ||
        part.back() == L' ' || part.find_first_of(L":\\<>|\"?*") != part.npos ||
        std::any_of(part.begin(), part.end(), [](wchar_t ch) { return ch < 32; }))
        return false;
    auto stem = part.substr(0, part.find(L'.'));
    stem = stem.substr(0, stem.find_last_not_of(L' ') + 1);
    const auto equals = [&](std::wstring_view other) {
        return CompareStringOrdinal(stem.data(), static_cast<int>(stem.size()),
                                    other.data(), static_cast<int>(other.size()), TRUE) == CSTR_EQUAL;
    };
    if (equals(L"CON") || equals(L"PRN") || equals(L"AUX") || equals(L"NUL") ||
        equals(L"CONIN$") || equals(L"CONOUT$")) return false;
    return stem.size() != 4 || std::wstring_view(L"123456789¹²³").find(stem.back()) == std::wstring_view::npos ||
           (CompareStringOrdinal(stem.data(), 3, L"COM", 3, TRUE) != CSTR_EQUAL &&
            CompareStringOrdinal(stem.data(), 3, L"LPT", 3, TRUE) != CSTR_EQUAL);
}

std::wstring final_path(HANDLE file) {
    const DWORD capacity = GetFinalPathNameByHandleW(file, nullptr, 0, VOLUME_NAME_DOS);
    check_win(capacity != 0, L"io", L"解析文件路径失败");
    std::wstring path(capacity, L'\0');
    const DWORD size = GetFinalPathNameByHandleW(file, path.data(), capacity, VOLUME_NAME_DOS);
    check_win(size != 0 && size < capacity, L"io", L"解析文件路径失败");
    path.resize(size);
    return path;
}
}  // namespace

std::optional<Key> read_credential(std::wstring_view service) {
    const auto entry = retry_crypto([&] {
        auto primary = credential_at(std::wstring(service));
        if (primary && primary->UserName && std::wstring_view(primary->UserName) == user) return primary;
        return credential_at(std::wstring(user) + L"@" + std::wstring(service));
    });
    if (!entry || !entry->UserName || std::wstring_view(entry->UserName) != user) return std::nullopt;

    const auto size = entry->CredentialBlobSize;
    const auto* blob = entry->CredentialBlob;
    std::wstring encoded;
    if (size >= 2 && (blob[1] == 0 || (blob[0] == 0xff && blob[1] == 0xfe) ||
                       (blob[0] == 0xfe && blob[1] == 0xff))) {
        const bool big_endian = blob[0] == 0xfe && blob[1] == 0xff;
        const DWORD start = big_endian || (blob[0] == 0xff && blob[1] == 0xfe) ? 2 : 0;
        for (DWORD pos = start; pos + 1 < size; pos += 2) {
            const auto low = blob[pos + (big_endian ? 1 : 0)];
            const auto high = blob[pos + (big_endian ? 0 : 1)];
            encoded.push_back(static_cast<wchar_t>(low | (high << 8)));
        }
    } else if (size) {
        try {
            encoded = winrt::to_hstring(std::string_view(reinterpret_cast<const char*>(blob), size));
        } catch (const winrt::hresult_error&) {
            throw InvalidCredential{{L"crypto", L"Windows 凭据中的主密钥编码无效"}};
        }
    }
    if (!encoded.empty() && encoded.back() == L'\0') encoded.pop_back();
    try {
        const auto raw = unbase64(encoded);
        require(raw.size() == Key{}.size(), L"crypto", L"Windows 凭据中的主密钥长度无效");
        Key key{};
        std::copy(raw.begin(), raw.end(), key.begin());
        return key;
    } catch (const HostError&) {
        throw InvalidCredential{{L"crypto", L"Windows 凭据中的主密钥无效"}};
    }
}

void write_credential(std::wstring_view service, const Key& key) {
    // Atlas owns its service name. Keep other usernames intact if the service is shared.
    auto target = std::wstring(service);
    const auto existing = retry_crypto([&] { return credential_at(target); });
    if (existing && (!existing->UserName || std::wstring_view(existing->UserName) != user))
        target = std::wstring(user) + L"@" + target;
    auto encoded = base64(key);
    CREDENTIALW entry{};
    entry.Type = CRED_TYPE_GENERIC;
    entry.TargetName = target.data();
    entry.UserName = const_cast<LPWSTR>(user);
    entry.CredentialBlob = reinterpret_cast<LPBYTE>(encoded.data());
    entry.CredentialBlobSize = static_cast<DWORD>(encoded.size() * sizeof(wchar_t));
    entry.Persist = CRED_PERSIST_ENTERPRISE;
    retry_crypto([&] {
        if (!CredWriteW(&entry, 0))
            throw CryptoUnavailable{{L"crypto", L"写入 Windows 凭据失败（" + std::to_wstring(GetLastError()) + L"）"}};
    });
}

Nonce random_nonce() {
    Nonce nonce{};
    random_bytes(nonce);
    return nonce;
}

Bytes encrypt(const Key& key, const Nonce& nonce, std::string_view name, std::span<const BYTE> plain) {
    std::array<BYTE, tag_size> tag{};
    const auto ciphertext = retry_crypto([&] { return transform(true, key, nonce, name, plain, tag); });
    Bytes output(magic.begin(), magic.end());
    output.reserve(prefix + ciphertext.size() + tag.size());
    output.insert(output.end(), nonce.begin(), nonce.end());
    output.insert(output.end(), ciphertext.begin(), ciphertext.end());
    output.insert(output.end(), tag.begin(), tag.end());
    return output;
}

Bytes decrypt(const Key& key, std::string_view name, std::span<const BYTE> encrypted) {
    require(encrypted.size() >= prefix + tag_size &&
            std::equal(magic.begin(), magic.end(), encrypted.begin()),
            L"crypto", L"无效的 JLUT1 记录");
    Nonce nonce{};
    std::copy_n(encrypted.begin() + magic.size(), nonce.size(), nonce.begin());
    std::array<BYTE, tag_size> tag{};
    std::copy_n(encrypted.end() - tag.size(), tag.size(), tag.begin());
    return retry_crypto([&] {
        return transform(false, key, nonce, name, encrypted.subspan(prefix, encrypted.size() - prefix - tag.size()), tag);
    });
}

Storage::Storage(fs::path root, fs::path legacy, std::wstring service, std::wstring legacy_key_service, bool read_only)
    : root_(std::move(root)), legacy_(std::move(legacy)), service_(std::move(service)),
      legacy_key_service_(std::move(legacy_key_service)), read_only_(read_only) {}

namespace {
// Revision, writer PID and presence are authenticated as part of the record's AAD.
constexpr std::string_view version_magic = "SJW1";
constexpr size_t header_size = version_magic.size() + sizeof(uint64_t) + sizeof(DWORD) + 1;
constexpr std::wstring_view reset_file = L"storage-reset.pending";

std::optional<std::wstring> record_name(const fs::path& path) {
    const auto stem = path.stem().wstring();
    if (path.extension() == L".enc" && stem.starts_with(L"v-") && valid_name(std::wstring_view(stem).substr(2)))
        return stem.substr(2);
    return std::nullopt;
}

std::vector<fs::path> encrypted_files(const fs::path& directory) {
    std::vector<fs::path> paths;
    if (fs::exists(directory)) {
        for (const auto& entry : fs::directory_iterator(directory)) {
            if (record_name(entry.path()) && entry.is_regular_file()) paths.push_back(entry.path());
        }
    }
    return paths;
}

std::string record_aad(std::wstring_view name, std::span<const BYTE> header) {
    return winrt::to_string(name) + ":" + winrt::to_string(base64(header));
}


constexpr wchar_t lock_file[] = L"storage.lock";
constexpr wchar_t generation_file[] = L"storage-generation.json";
constexpr wchar_t high_water_file[] = L"storage-generation.watermark";
constexpr wchar_t migration_source_file[] = L"storage-msix-source";
constexpr wchar_t forgotten_record[] = L"storage-forget.enc";
constexpr wchar_t toast_history[] = L"storage-toast-history";
constexpr wchar_t reminder_toasts[] = L"reminders";
constexpr unsigned sequence_bits = 32;
constexpr uint64_t sequence_mask = (uint64_t{1} << sequence_bits) - 1;
constexpr uint64_t max_generation = max_store_revision >> sequence_bits;

std::optional<uint64_t> high_water(const fs::path& root) {
    const auto data = read_file(root / high_water_file);
    if (!data || data->size() != sizeof(uint64_t) * 2) return std::nullopt;
    uint64_t stamp[2]{};
    std::memcpy(stamp, data->data(), sizeof(stamp));
    if (stamp[0] > max_generation || stamp[1] != ~stamp[0]) return std::nullopt;
    return stamp[0];
}

void reserve_generation(const fs::path& root, uint64_t generation) {
    const uint64_t stamp[]{generation, ~generation};
    atomic_write(root / high_water_file, {reinterpret_cast<const BYTE*>(stamp), sizeof(stamp)});
}

class StorageLock {
public:
    explicit StorageLock(const fs::path& root, bool read_only = false) {
        if (!read_only) fs::create_directories(root);
        file_.attach(CreateFileW((root / lock_file).c_str(), GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, read_only ? OPEN_EXISTING : OPEN_ALWAYS,
            FILE_ATTRIBUTE_NORMAL, nullptr));
        if (!file_ && read_only) {
            const auto error = GetLastError();
            if (error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) return;
        }
        check_win(static_cast<bool>(file_), L"io", L"打开存储锁失败");
        check_win(LockFileEx(file_.get(), LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &region_),
                  L"io", L"锁定存储目录失败");
    }

    ~StorageLock() { if (file_) UnlockFileEx(file_.get(), 0, 1, 0, &region_); }
    explicit operator bool() const { return static_cast<bool>(file_); }
    StorageLock(const StorageLock&) = delete;
private:
    winrt::file_handle file_;
    OVERLAPPED region_{};
};

template <typename Read>
auto storage_read(const fs::path& root, bool read_only, Read read) {
    const StorageLock lock(root, read_only);
    if (lock) return read();

    // MCP can read an old or empty archive without creating its lock file.
    // If a new writer created the lock during this read, repeat under that lock.
    const auto lock_path = root / lock_file;
    try {
        auto result = read();
        if (!fs::exists(lock_path)) return result;
    } catch (...) {
        if (!fs::exists(lock_path)) throw;
    }
    const StorageLock initialized(root, true);
    return read();
}

struct Recovery {
    StorageReset notice;
    std::wstring phase = L"complete";
    std::wstring package_family;
    bool rebase_records = false;

    uint64_t floor() const { return notice.generation << sequence_bits; }
    bool complete() const { return phase == L"complete"; }
};

std::optional<Recovery> decode_recovery(const Bytes& data) {
    JsonObject fields{nullptr};
    try {
        if (!JsonObject::TryParse(winrt::to_hstring(std::string_view(
                reinterpret_cast<const char*>(data.data()), data.size())), fields)) return std::nullopt;
        const auto generation = fields.GetNamedNumber(L"generation");
        if (!(generation >= 0 && generation <= static_cast<double>(max_generation)) ||
                generation != static_cast<uint64_t>(generation)) return std::nullopt;
        Recovery recovery{{static_cast<uint64_t>(generation), std::wstring(fields.GetNamedString(L"reason")),
                          fields.GetNamedBoolean(L"pending")}, std::wstring(fields.GetNamedString(L"phase")),
                          std::wstring(fields.GetNamedString(L"packageFamily", L"")),
                          fields.GetNamedBoolean(L"rebaseRecords", false)};
        if (recovery.phase != L"isolate" && recovery.phase != L"key" &&
                recovery.phase != L"clear" && recovery.phase != L"forget" &&
                recovery.phase != L"msix-migrate" && !recovery.complete()) return std::nullopt;
        recovery.notice.complete = recovery.complete();
        return recovery;
    } catch (const winrt::hresult_error&) {
        return std::nullopt;
    }
}

Recovery read_recovery(const fs::path& root) {
    if (const auto data = read_file(root / generation_file)) {
        const auto recovery = decode_recovery(*data);
        require(recovery.has_value(), L"crypto", L"存档状态无效");
        return *recovery;
    }
    require(high_water(root).value_or(0) == 0, L"crypto", L"存档状态缺失");
    Recovery recovery;
    if (const auto data = read_file(root / reset_file)) {
        recovery.notice.reason.assign(data->begin(), data->end());
        recovery.notice.pending = true;
    }
    return recovery;
}

void save_recovery(const fs::path& root, const Recovery& recovery) {
    auto fields = object({{L"generation", num(static_cast<double>(recovery.notice.generation))},
                          {L"phase", str(recovery.phase)}, {L"reason", str(recovery.notice.reason)},
                          {L"pending", boolean(recovery.notice.pending)}});
    if (!recovery.package_family.empty()) fields.Insert(L"packageFamily", str(recovery.package_family));
    if (recovery.rebase_records) fields.Insert(L"rebaseRecords", boolean(true));
    atomic_write(root / generation_file, utf8(fields));
}

bool valid_package_family(std::wstring_view family) {
    return !family.empty() && family.find_first_not_of(
        L"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.") == family.npos &&
        family.back() != L'.';
}

fs::path msix_private_root(const fs::path& shared, std::wstring_view family) {
    require(valid_package_family(family), L"crypto", L"旧 MSIX 包标识无效");
    return shared.parent_path().parent_path() / L"Packages" / family / L"LocalCache/Local/SuperJLU/Atlas";
}

Recovery writable_archive(const fs::path& root) {
    const auto recovery = read_recovery(root);
    require(recovery.complete(), L"crypto", L"存档隔离待完成，请重新启动 SuperJLU");
    return recovery;
}

struct RevisionHeader {
    uint64_t revision;
    DWORD writer;
    bool versioned;
};

std::optional<RevisionHeader> revision_header(const fs::path& path, bool file_identity = false) {
    winrt::file_handle file(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE,
        nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
    if (!file) {
        const auto error = GetLastError();
        if (error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) return std::nullopt;
        fail(L"io", L"打开变更存档失败 (" + std::to_wstring(error) + L") " + path.native());
    }
    if (file_identity) {
        BY_HANDLE_FILE_INFORMATION info{};
        check_win(GetFileInformationByHandle(file.get(), &info), L"io", L"读取托盘缓存文件标识失败");
        return RevisionHeader{(uint64_t{info.nFileIndexHigh} << 32) | info.nFileIndexLow, 0, false};
    }
    std::array<BYTE, header_size> header{};
    DWORD size = 0;
    check_win(ReadFile(file.get(), header.data(), static_cast<DWORD>(header.size()), &size, nullptr),
              L"io", L"读取存档修订头失败");
    if (size != header.size() || !std::equal(version_magic.begin(), version_magic.end(), header.begin())) {
        FILETIME modified{};
        check_win(GetFileTime(file.get(), nullptr, nullptr, &modified), L"io", L"读取旧存档时间失败");
        return RevisionHeader{(uint64_t{modified.dwHighDateTime} << 32) | modified.dwLowDateTime, 0, false};
    }
    uint64_t revision = 0;
    DWORD writer = 0;
    std::memcpy(&revision, header.data() + version_magic.size(), sizeof(revision));
    std::memcpy(&writer, header.data() + version_magic.size() + sizeof(revision), sizeof(writer));
    return RevisionHeader{revision, writer, true};
}

uint64_t next_generation(uint64_t generation, const std::vector<fs::path>& active) {
    for (const auto& file : active) {
        if (const auto header = revision_header(file); header && header->versioned && header->revision <= max_store_revision)
            generation = std::max(generation, header->revision >> sequence_bits);
    }
    require(generation < max_generation, L"io", L"存档代次已经用尽");
    return generation + 1;
}

void prune_quarantine(const fs::path& root) {
    const auto quarantine = root / L"storage-quarantine";
    const auto cutoff = fs::file_time_type::clock::now() - std::chrono::hours(30 * 24);
    std::error_code error;
    for (fs::directory_iterator it(quarantine, error), end; !error && it != end; it.increment(error)) {
        std::error_code removal;
        if (it->last_write_time(removal) <= cutoff && !removal) fs::remove_all(it->path(), removal);
        if (removal) OutputDebugStringW(L"稍后重试清理过期存档隔离目录");
    }
    if (error && error != std::errc::no_such_file_or_directory)
        OutputDebugStringW(L"稍后重试扫描存档隔离目录");
}

void prune_write_temps(const fs::path& directory) {
    std::error_code error;
    for (fs::directory_iterator it(directory, error), end; !error && it != end; it.increment(error)) {
        const auto name = it->path().filename().wstring();
        const auto suffix = name.find(L'{');
        if (suffix == name.npos || name.size() - suffix != 38 || name.back() != L'}' ||
                !record_name(name.substr(0, suffix))) continue;
        GUID guid{};
        if (FAILED(CLSIDFromString(name.c_str() + suffix, &guid))) continue;
        std::error_code removal;
        fs::remove(it->path(), removal);
        if (removal) OutputDebugStringW(L"稍后重试清理存档临时文件");
    }
    if (error && error != std::errc::no_such_file_or_directory)
        OutputDebugStringW(L"稍后重试扫描存档临时文件");
}
}  // namespace

#ifdef ATLAS_STORAGE_TESTS
void set_storage_test_crypto_status(LONG status, unsigned count) {
    test_crypto_status = status;
    test_crypto_count = count;
}

void set_storage_test_directory_status(DWORD completion, DWORD rearm, bool zero_bytes) {
    test_completion_error = completion;
    test_rearm_error = rearm;
    test_zero_bytes = zero_bytes;
}

void set_storage_test_credential_error(DWORD error) { test_credential_error = error; }
void set_storage_test_interrupt(std::wstring_view step) { test_interrupt = step; }
#endif

StoreChanges::StoreChanges(const fs::path& root)
    : directory_(root), signal_(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {
    check_win(static_cast<bool>(signal_), L"io", L"创建存档变化事件失败");
    fs::create_directories(directory_);
    directory_handle_.attach(CreateFileW(directory_.c_str(), FILE_LIST_DIRECTORY,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, nullptr));
    check_win(static_cast<bool>(directory_handle_), L"io", L"监视存档目录失败");
    try {
        take(false);
    } catch (const HostError& error) {
        OutputDebugStringW(error.message.c_str());
    } catch (const winrt::hresult_error& error) {
        OutputDebugStringW(error.message().c_str());
    } catch (const std::exception& error) {
        OutputDebugStringA(error.what());
    }
}

StoreChanges::~StoreChanges() {
    if (!watching_) return;
    CancelIoEx(directory_handle_.get(), &change_);
    DWORD ignored = 0;
    GetOverlappedResult(directory_handle_.get(), &change_, &ignored, TRUE);
}

bool StoreChanges::watch() {
    ResetEvent(signal_.get());
    change_ = {};
    change_.hEvent = signal_.get();
    DWORD error = ERROR_SUCCESS;
#ifdef ATLAS_STORAGE_TESTS
    error = std::exchange(test_rearm_error, ERROR_SUCCESS);
#endif
    if (!error && ReadDirectoryChangesW(directory_handle_.get(), notices_.data(),
            static_cast<DWORD>(notices_.size()), TRUE,
            FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE,
            nullptr, &change_, nullptr)) {
        watching_ = true;
        return true;
    }
    if (!error) error = GetLastError();
    if (error != ERROR_NOTIFY_ENUM_DIR)
        fail(L"io", L"登记存档变化失败（" + std::to_wstring(error) + L"）");
    return false;
}

StoreChange StoreChanges::take(bool notified) {
    DWORD size = 0;
    if (notified && std::exchange(watching_, false)) {
        const auto ok = GetOverlappedResult(directory_handle_.get(), &change_, &size, FALSE);
        auto error = ok ? ERROR_SUCCESS : GetLastError();
#ifdef ATLAS_STORAGE_TESTS
        if (test_completion_error) error = std::exchange(test_completion_error, ERROR_SUCCESS);
        if (std::exchange(test_zero_bytes, false)) size = 0;
#endif
        if (error != ERROR_SUCCESS && error != ERROR_NOTIFY_ENUM_DIR) {
            scan_pending_ = true;
            ResetEvent(signal_.get());
            fail(L"io", L"读取存档变化失败（" + std::to_wstring(error) + L"）");
        }
        if (error == ERROR_NOTIFY_ENUM_DIR) size = 0;
    }
    if (notified && !size) scan_pending_ = true;
    for (DWORD at = 0; at < size;) {
        const auto& change = *reinterpret_cast<const FILE_NOTIFY_INFORMATION*>(notices_.data() + at);
        const std::wstring_view path(change.FileName, change.FileNameLength / sizeof(wchar_t));
        if (path == generation_file || path == reset_file || path == L"store" ||
                path == L"tray\\store" ||
                (path.starts_with(L"store\\") && record_name(path.substr(6))) ||
                (path.starts_with(L"tray\\store\\") && record_name(path.substr(11)))) {
            scan_pending_ = true;
            break;
        }
        if (!change.NextEntryOffset) break;
        at += change.NextEntryOffset;
    }
    if (!watching_) {
        scan_pending_ = true;
        watch();
    }
    if (!scan_pending_) return {};
    auto changed = scan();
    scan_pending_ = !watching_;
    return changed;
}

StoreChange StoreChanges::scan() {
    const StorageLock lock(directory_);
    const auto recovery = read_recovery(directory_);
    StoreChange changed;
    if (recovery.notice.generation != generation_ || recovery.complete() != complete_)
        changed.reset = recovery.notice;
    if (!recovery.complete()) {
        generation_ = recovery.notice.generation;
        complete_ = false;
        return changed;
    }
    std::map<std::wstring, Stamp> current;
    for (const auto& file : encrypted_files(directory_ / L"store")) {
        const auto name = record_name(file).value();
        const auto header = revision_header(file);
        if (!header) continue;
        const Stamp stamp{header->revision, header->writer};
        const auto before = known_.find(name);
        if ((before == known_.end() || before->second != stamp) && stamp.second != GetCurrentProcessId())
            changed.names.insert(name);
        current.emplace(name, stamp);
    }
    for (const auto& entry : known_) {
        if (!current.contains(entry.first)) changed.names.insert(entry.first);
    }
    if (changed.reset) changed.names.insert(L"core_state");
    std::map<std::wstring, Stamp> tray;
    for (const auto* name : {L"snapshot", L"reminders"}) {
        try {
            if (const auto stamp = revision_header(
                    directory_ / L"tray/store" / (std::wstring(L"v-") + name + L".enc"), true))
                tray.emplace(name, Stamp{stamp->revision, stamp->writer});
        } catch (const HostError& error) {
            OutputDebugStringW(error.message.c_str());
        }
    }
    changed.tray = tray != known_tray_ || changed.reset.has_value();
    known_tray_ = std::move(tray);
    known_ = std::move(current);
    generation_ = recovery.notice.generation;
    complete_ = true;
    return changed;
}

Key Storage::master_key() const {
    try {
        if (auto key = read_credential(service_)) return *key;
    } catch (const InvalidCredential&) {
        if (!encrypted_files(root_ / L"store").empty()) throw;
    }
    require(encrypted_files(root_ / L"store").empty(), L"crypto",
            L"找不到存档绑定的 Windows 主密钥，请重新启动 SuperJLU");
    Key key{};
    random_bytes(key);
    write_credential(service_, key);
    return key;
}

fs::path Storage::record(std::wstring_view name, bool secret) const {
    require(valid_name(name), L"denied", L"无效的存储键名");
    // A prefix also allows valid keys named con, aux, nul and similar.
    return root_ / (secret ? L"store" : L"prefs") /
           (L"v-" + std::wstring(name) + (secret ? L".enc" : L".json"));
}

StoreRecord Storage::read_record(std::wstring_view name, const std::optional<Key>& key,
                                 uint64_t floor, bool cache, bool rebase) const {
    const auto path = record(name, true);
    const auto data = read_file(cache ? root_ / L"tray/store" / path.filename() : path);
    if (!data) return {nil(), floor, 0, false};
    require(key.has_value(), L"crypto", L"找不到 Windows 凭据中的主密钥");
    StoreRecord result{nil(), floor + 1, 0, true};
    const auto bytes = std::span<const BYTE>(*data);
    auto encrypted = bytes;
    auto aad = winrt::to_string(name);
    if (bytes.size() >= header_size && std::equal(version_magic.begin(), version_magic.end(), bytes.begin())) {
        const auto header = bytes.first(header_size);
        std::memcpy(&result.revision, header.data() + version_magic.size(), sizeof(result.revision));
        std::memcpy(&result.writer, header.data() + version_magic.size() + sizeof(result.revision), sizeof(result.writer));
        result.present = header.back() != 0;
        aad = record_aad(name, header);
        encrypted = bytes.subspan(header_size);
    }
    const auto plain = decrypt(*key, aad, encrypted);
    if (rebase && result.revision && result.revision < floor)
        result.revision = floor + std::max<uint64_t>(1, result.revision & sequence_mask);
    require(result.revision > floor && result.revision <= (floor ? floor + sequence_mask : max_store_revision) &&
            (encrypted.size() == bytes.size() || bytes[header_size - 1] <= 1),
            L"crypto", L"存档修订头无效");
    JsonValue value{nullptr};
    require(JsonValue::TryParse(winrt::to_hstring(std::string_view(
                reinterpret_cast<const char*>(plain.data()), plain.size())), value),
            L"crypto", L"加密存档不是有效 JSON");
    if (result.present) result.value = value;
    return result;
}

StoreRecord Storage::read_record(std::wstring_view name, uint64_t floor, bool cache, bool rebase) const {
    const auto path = record(name, true);
    if (!fs::exists(cache ? root_ / L"tray/store" / path.filename() : path)) return {nil(), floor};
    return read_record(name, read_credential(service_), floor, cache, rebase);
}

StoreRecord Storage::get_versioned(std::wstring_view name, StorageReset* reset) const {
    return storage_read(root_, read_only_, [&] {
        const auto recovery = writable_archive(root_);
        if (reset) *reset = recovery.notice;
        return read_record(name, recovery.floor(), false, recovery.rebase_records);
    });
}

IJsonValue Storage::get(std::wstring_view name, bool secret) {
    if (secret) return get_versioned(name).value;
    const auto data = read_file(record(name, false));
    return data ? parse(std::string(data->begin(), data->end())) : nil();
}

std::optional<uint64_t> Storage::commit(std::wstring_view name, std::optional<uint64_t> expected,
                                        const IJsonValue& value, bool present) {
    const StorageLock lock(root_);
    auto recovery = writable_archive(root_);
    const auto path = record(name, true);
    const auto current_key = fs::exists(path) ? read_credential(service_) : std::nullopt;
    const auto current = read_record(name, current_key, recovery.floor(), false, recovery.rebase_records);
    if (expected && *expected != current.revision) return std::nullopt;
    const auto limit = recovery.notice.generation ? recovery.floor() + sequence_mask : max_store_revision;
    require(current.revision < limit, L"io", L"存档修订号已经用尽");
    bool forget = false;
    IJsonValue notice = nil();
    if (name == L"core_state" && value.ValueType() == JsonValueType::Object) {
        const auto archive = value.GetObject();
        const auto credentials = archive.GetNamedValue(L"credentialRevisions", nil());
        if (credentials.ValueType() == JsonValueType::Object) {
            const auto before = current.value.ValueType() == JsonValueType::Object ?
                current.value.GetObject().GetNamedObject(L"credentialRevisions", JsonObject{}) : JsonObject{};
            for (const auto& entry : credentials.GetObject()) {
                if (entry.Value().Stringify() != before.GetNamedValue(entry.Key(), nil()).Stringify()) {
                    forget = true;
                    break;
                }
            }
        }
        notice = archive.GetNamedValue(L"storageReset", nil());
    }
    if (forget) {
        recovery.notice.generation = next_generation(
            std::max(recovery.notice.generation, high_water(root_).value_or(0)), encrypted_files(root_ / L"store"));
        recovery.rebase_records = true;
        recovery.phase = L"forget";
        if (!recovery.notice.pending) recovery.notice.reason.clear();
    }
    const auto revision = forget ? recovery.floor() + 1 : current.revision + 1;
    const auto writer = GetCurrentProcessId();
    Bytes data(version_magic.begin(), version_magic.end());
    const auto* rev_bytes = reinterpret_cast<const BYTE*>(&revision);
    data.insert(data.end(), rev_bytes, rev_bytes + sizeof(revision));
    const auto* pid_bytes = reinterpret_cast<const BYTE*>(&writer);
    data.insert(data.end(), pid_bytes, pid_bytes + sizeof(writer));
    data.push_back(present ? 1 : 0);
    const auto plain = utf8(value);
    const auto key = current_key ? *current_key : master_key();
    const auto encrypted = encrypt(key, random_nonce(), record_aad(name, data),
        {reinterpret_cast<const BYTE*>(plain.data()), plain.size()});
    data.insert(data.end(), encrypted.begin(), encrypted.end());

    const bool acknowledge = recovery.notice.pending && notice.ValueType() == JsonValueType::Object &&
        notice.GetObject().GetNamedString(L"reason", L"") == std::wstring_view(recovery.notice.reason);
    if (acknowledge) {
        recovery.notice.pending = false;
    }
    if (forget) {
        atomic_write(root_ / forgotten_record, data);
        save_recovery(root_, recovery);
        finish_recovery();
    } else {
        atomic_write(path, data);
        if (acknowledge) {
            if (fs::exists(root_ / generation_file)) save_recovery(root_, recovery);
            else fs::remove(root_ / reset_file);
        }
    }
    return revision;
}

void Storage::set(std::wstring_view name, const IJsonValue& value, bool secret) {
    if (secret) commit(name, std::nullopt, value, true);
    else atomic_write(record(name, false), utf8(value));
}

void Storage::remove(std::wstring_view name) {
    commit(name, std::nullopt, nil(), false);
}

std::optional<uint64_t> Storage::compare_and_set(std::wstring_view name, uint64_t revision, const IJsonValue& value) {
    return commit(name, revision, value, true);
}

JsonArray Storage::list(StorageReset* reset) const {
    return storage_read(root_, read_only_, [&] {
        const auto recovery = writable_archive(root_);
        if (reset) *reset = recovery.notice;
        std::vector<std::wstring> names;
        const auto files = encrypted_files(root_ / L"store");
        const auto key = files.empty() ? std::nullopt : read_credential(service_);
        for (const auto& file : files) {
            const auto name = record_name(file).value();
            if (read_record(name, key, recovery.floor(), false, recovery.rebase_records).present) names.push_back(name);
        }
        std::sort(names.begin(), names.end());
        JsonArray result;
        for (const auto& name : names) result.Append(str(name));
        return result;
    });
}

IJsonValue Storage::get_cache(std::wstring_view name) const {
    const StorageLock lock(root_);
    writable_archive(root_);
    return read_record(name, 0, true).value;
}

void Storage::check_basis(std::optional<uint64_t> basis, uint64_t floor, bool rebase) const {
    if (basis && read_record(L"core_state", floor, false, rebase).revision != *basis)
        fail(L"conflict", L"存档已更新，请重新发布托盘数据");
}

void Storage::write_cache(std::wstring_view name, const IJsonValue& value, std::optional<uint64_t> basis) const {
    IJsonValue payload = value;
    if (basis) {
        auto fields = JsonObject::Parse(value.Stringify());
        fields.Insert(L"basis", num(static_cast<double>(*basis)));
        payload = fields;
    }
    const auto plain = utf8(payload);
    atomic_write(root_ / L"tray/store" / record(name, true).filename(),
        encrypt(master_key(), random_nonce(), winrt::to_string(name),
            {reinterpret_cast<const BYTE*>(plain.data()), plain.size()}));
}

void Storage::set_cache(std::wstring_view name, const IJsonValue& value, uint64_t generation,
                        std::optional<uint64_t> basis) {
    const StorageLock lock(root_);
    const auto recovery = read_recovery(root_);
    require(recovery.complete() && (basis || recovery.notice.generation == generation), basis ? L"conflict" : L"io",
            L"本地存储已重置，旧托盘数据未保存");
    check_basis(basis, recovery.floor(), recovery.rebase_records);
    write_cache(name, value, basis);
}

bool Storage::use_cache(std::wstring_view name, uint64_t generation,
                        const std::function<void(const IJsonValue&, const CacheSave&)>& action,
                        std::optional<uint64_t> basis) {
    const StorageLock lock(root_);
    const auto recovery = read_recovery(root_);
    if (!recovery.complete() || (!basis && recovery.notice.generation != generation)) return false;
    check_basis(basis, recovery.floor(), recovery.rebase_records);
    IJsonValue saved = nil();
    try {
        saved = read_record(name, 0, true).value;
    } catch (const HostError& error) {
        OutputDebugStringW(error.message.c_str());
    } catch (const winrt::hresult_error& error) {
        OutputDebugStringW(error.message().c_str());
    }
    action(saved, [&](const auto& value) { write_cache(name, value, basis); });
    return true;
}

bool Storage::while_current(uint64_t generation, const std::function<void()>& action) {
    const StorageLock lock(root_);
    const auto recovery = read_recovery(root_);
    if (!recovery.complete() || recovery.notice.generation != generation) return false;
    action();
    return true;
}

void Storage::remember_toast(uint64_t generation, std::wstring_view tag, std::wstring_view reminder) {
    const auto batch = root_ / toast_history / std::to_wstring(generation);
    if (reminder.empty()) atomic_write(batch / tag, "");
    else atomic_write(batch / reminder_toasts / tag, winrt::to_string(reminder));
}

static void revoke_reminder_batch(const fs::path& batch, const std::set<std::wstring>& active,
                                  const std::function<void(std::wstring_view)>& remove) {
    if (!fs::exists(batch)) return;
    for (const auto& marker : fs::directory_iterator(batch)) {
        if (marker.path().filename().wstring().size() == 38) {
            const auto id = read_file(marker.path()).value();
            const auto tag = std::wstring(winrt::to_hstring(std::string_view(
                reinterpret_cast<const char*>(id.data()), id.size())));
            if (active.contains(tag)) continue;
            remove(tag);
            recovery_checkpoint(L"revoke-toast");
        }
        fs::remove(marker.path());
    }
}

void Storage::revoke_reminder_toasts(uint64_t generation, const std::set<std::wstring>& active,
                                     const std::function<void(std::wstring_view)>& remove) {
    revoke_reminder_batch(root_ / toast_history / std::to_wstring(generation) / reminder_toasts, active, remove);
}

void Storage::revoke_toasts(const std::function<void(std::wstring_view)>& remove) {
    const StorageLock lock(root_);
    const auto current = std::to_wstring(read_recovery(root_).notice.generation);
    const auto history = root_ / toast_history;
    if (!fs::exists(history)) return;
    for (const auto& batch : fs::directory_iterator(history)) {
        if (batch.path().filename() == current) continue;
        revoke_reminder_batch(batch.path() / reminder_toasts, {}, remove);
        fs::remove(batch.path() / reminder_toasts);
        for (const auto& tag : fs::directory_iterator(batch.path())) {
            const auto name = tag.path().filename().wstring();
            if (name.size() == 38) {
                remove(name);
                recovery_checkpoint(L"revoke-toast");
            }
            fs::remove(tag.path());
        }
        fs::remove(batch.path());
    }
}

void Storage::begin_msix_migration(std::wstring_view family) {
    const auto source = msix_private_root(root_, family);
    const StorageLock source_lock(source, true);
    const auto active = encrypted_files(source / L"store");
    if (active.empty()) return;
    auto recovery = writable_archive(source);
    const Storage private_store(source, {}, service_, legacy_key_service_, true);
    const auto key = read_credential(service_);
    for (const auto& file : active)
        private_store.read_record(*record_name(file), key, recovery.floor(), false, recovery.rebase_records);
    recovery.phase = L"msix-migrate";
    recovery.package_family = family;
    atomic_write(root_ / migration_source_file, winrt::to_string(family));
    save_recovery(root_, recovery);
}

void Storage::recover(std::wstring_view package_family) {
    const StorageLock lock(root_);
    auto recovery = read_recovery(root_);
    prune_write_temps(root_ / L"store");
    prune_write_temps(root_ / L"tray/store");
    if (recovery.notice.generation > high_water(root_).value_or(0))
        reserve_generation(root_, recovery.notice.generation);
    if (recovery.complete() && !package_family.empty() && !fs::exists(root_ / generation_file) &&
            !recovery.notice.pending && !fs::exists(root_ / L"storage-quarantine") &&
            encrypted_files(root_ / L"store").empty()) {
        begin_msix_migration(package_family);
        recovery = read_recovery(root_);
    }
    if (recovery.complete()) {
        const auto active = encrypted_files(root_ / L"store");
        if (active.empty()) {
            prune_quarantine(root_);
            return;
        }

        std::wstring reason;
        auto key = read_credential(service_);
        if (!key) {
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
            key = read_credential(service_);
        }
        if (!key) {
            reason = L"key-missing";
        } else {
            try {
                for (const auto& file : active)
                    read_record(record_name(file).value(), key, recovery.floor(), false, recovery.rebase_records);
            } catch (const AuthenticationFailed&) {
                reason = L"corrupt";
            }
        }
        if (reason.empty()) {
            prune_quarantine(root_);
            return;
        }

        recovery = {{next_generation(std::max(recovery.notice.generation, high_water(root_).value_or(0)), active),
                     std::move(reason), true}, L"isolate", recovery.package_family};
        save_recovery(root_, recovery);
    }
    finish_recovery();
    prune_quarantine(root_);
}

void Storage::finish_recovery() {
    auto recovery = read_recovery(root_);
    if (recovery.notice.generation > high_water(root_).value_or(0))
        reserve_generation(root_, recovery.notice.generation);
    if (recovery.phase == L"msix-migrate") {
        recovery_checkpoint(L"msix-migrate");
        const auto source = msix_private_root(root_, recovery.package_family);
        const StorageLock source_lock(source, true);
        const auto migrate_records = [&](const fs::path& relative, DWORD flags = 0) {
            const auto paths = encrypted_files(source / relative);
            if (paths.empty()) return;
            const auto to = root_ / relative;
            fs::create_directories(to);
            for (const auto& from : paths) move_file(from, to / from.filename(), flags);
        };
        const auto move_directory = [&](const fs::path& relative) {
            const auto from = source / relative;
            if (!fs::exists(from)) return;
            const auto to = root_ / relative;
            fs::create_directories(to.parent_path());
            if (fs::exists(to)) return;
            move_file(from, to, 0);
        };
        migrate_records(L"store");
        recovery_checkpoint(L"msix-store");
        try {
            migrate_records(L"tray/store", MOVEFILE_REPLACE_EXISTING);
        } catch (const HostError& error) {
            OutputDebugStringW(error.message.c_str());
        } catch (const fs::filesystem_error& error) {
            OutputDebugStringA(error.what());
        }
        recovery_checkpoint(L"msix-cache");
        move_directory(L"storage-quarantine");
        recovery_checkpoint(L"msix-quarantine");
        move_directory(L"prefs");
    }
    if (recovery.phase == L"isolate") {
        const auto batch = root_ / L"storage-quarantine" / std::to_wstring(recovery.notice.generation);
        const auto move = [&](const fs::path& relative) {
            const auto source = root_ / relative;
            if (!fs::exists(source)) return;
            const auto target = batch / relative;
            fs::create_directories(target.parent_path());
            move_file(source, target, 0);
        };
        move(L"store");
        recovery_checkpoint(L"isolate-store");
        move(L"tray/store");
        recovery_checkpoint(L"isolate-cache");
        recovery.phase = L"key";
        save_recovery(root_, recovery);
    }
    if (recovery.phase == L"key" && recovery.notice.reason == L"key-missing") master_key();
    if (recovery.phase == L"clear" || recovery.phase == L"forget") {
        const auto erase = [](const fs::path& base, std::wstring_view path, std::wstring_view step) {
            fs::remove_all(base / path);
            recovery_checkpoint(step);
        };
        if (recovery.phase == L"clear") {
            erase(root_, L"store", L"clear-store");
            erase(root_, forgotten_record, L"clear-staged");
            erase(root_, reset_file, L"clear-notice");
        } else if (fs::exists(root_ / forgotten_record)) {
            move_file(root_ / forgotten_record, record(L"core_state", true), MOVEFILE_REPLACE_EXISTING);
            recovery_checkpoint(L"forget-commit");
        }
        erase(root_, L"tray/store", L"clear-cache");
        erase(root_, L"storage-quarantine", L"clear-quarantine");
        if (!recovery.package_family.empty()) {
            const auto source = msix_private_root(root_, recovery.package_family);
            const StorageLock source_lock(source, true);
            if (recovery.phase == L"clear") {
                erase(source, L"store", L"clear-private-store");
                erase(source, forgotten_record, L"clear-private-staged");
                erase(source, reset_file, L"clear-private-notice");
            }
            erase(source, L"tray/store", L"clear-private-cache");
            erase(source, L"storage-quarantine", L"clear-private-quarantine");
        }
    }
    recovery.phase = L"complete";
    save_recovery(root_, recovery);
}

void Storage::clear_for_user(std::wstring_view package_family) {
    const StorageLock lock(root_);
    const auto metadata = read_file(root_ / generation_file);
    const auto previous = metadata ? decode_recovery(*metadata) : std::nullopt;
    if (previous && previous->phase == L"clear") {
        finish_recovery();
        return;
    }
    std::wstring family(package_family);
    if (previous && valid_package_family(previous->package_family)) family = previous->package_family;
    if (family.empty()) {
        if (const auto source = read_file(root_ / migration_source_file)) {
            const std::wstring saved(source->begin(), source->end());
            if (valid_package_family(saved)) family = saved;
        }
    }
    const auto water = high_water(root_);
    auto known = std::max(previous ? previous->notice.generation : 0, water.value_or(0));
    if (!family.empty()) {
        const auto source = msix_private_root(root_, family);
        const StorageLock source_lock(source, true);
        known = std::max(known, high_water(source).value_or(0));
        if (const auto state = read_file(source / generation_file)) {
            if (const auto private_state = decode_recovery(*state))
                known = std::max(known, private_state->notice.generation);
        }
    }
    // Upgrades without a watermark can still recover the generation from old record headers.
    const auto generation = next_generation(known, water || previous ? std::vector<fs::path>{} :
                                                                encrypted_files(root_ / L"store"));
    if (metadata && !previous) atomic_write(root_ / L"storage-generation.invalid", *metadata);
    save_recovery(root_, {{generation, L"", false}, L"clear", std::move(family)});
    recovery_checkpoint(L"clear-intent");
    finish_recovery();
}

void Storage::expire_quarantine() {
    const StorageLock lock(root_);
    if (read_recovery(root_).complete()) {
        prune_quarantine(root_);
        prune_write_temps(root_ / L"store");
        prune_write_temps(root_ / L"tray/store");
    }
}

StorageReset Storage::reset_state() const {
    return storage_read(root_, read_only_, [&] { return read_recovery(root_).notice; });
}

std::optional<std::wstring> Storage::pending_reset() const {
    const auto reset = reset_state();
    return reset.complete && reset.pending ? std::optional(reset.reason) : std::nullopt;
}

JsonArray Storage::list_legacy() const {
    std::vector<std::wstring> paths;
    if (fs::exists(legacy_)) {
        for (auto it = fs::recursive_directory_iterator(legacy_); it != fs::recursive_directory_iterator(); ++it) {
            const auto attrs = GetFileAttributesW(it->path().c_str());
            if (attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_REPARSE_POINT)) {
                it.disable_recursion_pending();
            } else if (!(attrs & FILE_ATTRIBUTE_DIRECTORY)) {
                const auto relative = it->path().lexically_relative(legacy_).generic_wstring();
                if (relative != L"ui_token" && relative != L"storage-key.wrapped")
                    paths.push_back(relative);
            }
        }
    }
    std::sort(paths.begin(), paths.end());
    JsonArray result;
    for (const auto& path : paths) result.Append(str(path));
    return result;
}

IJsonValue Storage::read_legacy(std::wstring_view relative) const {
    require(!relative.empty() && relative != L"ui_token" && relative != L"storage-key.wrapped",
            L"denied", L"无效的旧版数据路径");
    fs::path path = legacy_;
    while (!relative.empty()) {
        const auto slash = relative.find(L'/');
        const auto part = relative.substr(0, slash);
        require(regular_path_component(part), L"denied", L"无效的旧版数据路径");
        path /= part;
        if (slash == relative.npos) break;
        require(slash + 1 < relative.size(), L"denied", L"无效的旧版数据路径");
        relative.remove_prefix(slash + 1);
    }

    winrt::file_handle root(CreateFileW(legacy_.c_str(), FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS, nullptr));
    if (!root && (GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND)) return nil();
    check_win(static_cast<bool>(root), L"io", L"打开旧版数据目录失败");
    winrt::file_handle file(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE,
        nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
    if (!file && (GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND)) return nil();
    check_win(static_cast<bool>(file), L"io", L"打开旧版数据失败");
    const auto normalized_root = final_path(root.get()) + L"\\";
    const auto normalized_file = final_path(file.get());
    require(normalized_file.size() > normalized_root.size() &&
            CompareStringOrdinal(normalized_file.data(), static_cast<int>(normalized_root.size()),
                                 normalized_root.data(), static_cast<int>(normalized_root.size()), TRUE) == CSTR_EQUAL,
            L"denied", L"路径超出旧版数据目录");
    const auto normalized = fs::path(normalized_file);
    const auto basename = normalized.filename().wstring();
    require(CompareStringOrdinal(basename.c_str(), -1, L"ui_token", -1, TRUE) != CSTR_EQUAL &&
            CompareStringOrdinal(basename.c_str(), -1, L"storage-key.wrapped", -1, TRUE) != CSTR_EQUAL,
            L"denied", L"此旧版文件不属于可迁移数据");
    auto data = read_handle(file.get());
    if (CompareStringOrdinal(normalized.extension().c_str(), -1, L".enc", -1, TRUE) == CSTR_EQUAL) {
        const auto key = read_credential(legacy_key_service_);
        require(key.has_value(), L"crypto", L"找不到旧版 Windows 凭据中的主密钥");
        data = decrypt(*key, winrt::to_string(normalized.stem().wstring()), data);
    }
    return str(base64(data));
}
}  // namespace atlas
