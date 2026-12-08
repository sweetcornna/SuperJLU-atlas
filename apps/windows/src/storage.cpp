#include "storage.h"

#include <bcrypt.h>
#include <objbase.h>
#include <wincred.h>

#include <algorithm>
#include <cstring>
#include <memory>

namespace atlas {
namespace {
constexpr wchar_t user[] = L"storage-key";
constexpr std::string_view magic = "JLUT1";
constexpr size_t tag_size = 16;
constexpr size_t prefix = magic.size() + Nonce{}.size();

void crypto(NTSTATUS status) {
    require(status >= 0, L"crypto", L"AES-GCM 操作失败或记录校验失败");
}

void random_bytes(std::span<BYTE> bytes) {
    crypto(BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()),
                           BCRYPT_USE_SYSTEM_PREFERRED_RNG));
}

using Credential = std::unique_ptr<CREDENTIALW, decltype(&CredFree)>;

Credential credential_at(const std::wstring& target) {
    PCREDENTIALW raw = nullptr;
    if (!CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &raw) && GetLastError() != ERROR_NOT_FOUND)
        check_win(false, L"io", L"读取 Windows 凭据失败");
    return Credential(raw, CredFree);
}

class KeyHandle {
public:
    explicit KeyHandle(const Key& key) {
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
    crypto(operation(handle.get(), input.empty() ? &empty : const_cast<PUCHAR>(input.data()),
                     count, &info, nullptr, 0, output.empty() ? &empty : output.data(),
                     count, &written, 0));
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
    auto entry = credential_at(std::wstring(service));
    if (!entry || !entry->UserName || std::wstring_view(entry->UserName) != user)
        entry = credential_at(std::wstring(user) + L"@" + std::wstring(service));
    if (!entry) return std::nullopt;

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
        encoded = winrt::to_hstring(std::string_view(reinterpret_cast<const char*>(blob), size));
    }
    if (!encoded.empty() && encoded.back() == L'\0') encoded.pop_back();
    try {
        const auto raw = unbase64(encoded);
        require(raw.size() == Key{}.size(), L"crypto", L"Windows 凭据中的主密钥长度无效");
        Key key{};
        std::copy(raw.begin(), raw.end(), key.begin());
        return key;
    } catch (const HostError&) {
        fail(L"crypto", L"Windows 凭据中的主密钥无效");
    }
}

void write_credential(std::wstring_view service, const Key& key) {
    // Atlas owns its service name. Keep other usernames intact if the service is shared.
    auto target = std::wstring(service);
    const auto existing = credential_at(target);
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
    check_win(CredWriteW(&entry, 0), L"crypto", L"写入 Windows 凭据失败");
}

Nonce random_nonce() {
    Nonce nonce{};
    random_bytes(nonce);
    return nonce;
}

Bytes encrypt(const Key& key, const Nonce& nonce, std::string_view name, std::span<const BYTE> plain) {
    std::array<BYTE, tag_size> tag{};
    const auto ciphertext = transform(true, key, nonce, name, plain, tag);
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
    return transform(false, key, nonce, name, encrypted.subspan(prefix, encrypted.size() - prefix - tag.size()), tag);
}

Storage::Storage(fs::path root, fs::path legacy, std::wstring service, std::wstring legacy_key_service)
    : root_(std::move(root)), legacy_(std::move(legacy)), service_(std::move(service)),
      legacy_key_service_(std::move(legacy_key_service)) {}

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


class StorageLock {
public:
    explicit StorageLock(std::wstring name)
        : mutex_(CreateMutexW(nullptr, FALSE, name.c_str())) {
        check_win(static_cast<bool>(mutex_), L"io", L"创建存储锁失败");
        const auto result = WaitForSingleObject(mutex_.get(), INFINITE);
        check_win(result == WAIT_OBJECT_0 || result == WAIT_ABANDONED, L"io", L"等待存储锁失败");
    }
    ~StorageLock() { ReleaseMutex(mutex_.get()); }
    StorageLock(const StorageLock&) = delete;
private:
    winrt::handle mutex_;
};
}  // namespace

StoreChanges::StoreChanges(const fs::path& root)
    : directory_(root / L"store"), signal_(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {
    check_win(static_cast<bool>(signal_), L"io", L"创建存档变化事件失败");
    fs::create_directories(directory_);
    directory_handle_.attach(CreateFileW(directory_.c_str(), FILE_LIST_DIRECTORY,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, nullptr));
    check_win(static_cast<bool>(directory_handle_), L"io", L"监视存档目录失败");
    change_.hEvent = signal_.get();
    watch();
}

StoreChanges::~StoreChanges() {
    CancelIoEx(directory_handle_.get(), &change_);
    DWORD ignored = 0;
    GetOverlappedResult(directory_handle_.get(), &change_, &ignored, TRUE);
}

void StoreChanges::watch() {
    ResetEvent(signal_.get());
    check_win(ReadDirectoryChangesW(directory_handle_.get(), notices_.data(),
        static_cast<DWORD>(notices_.size()), FALSE, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE,
        nullptr, &change_, nullptr), L"io", L"读取存档变化失败");
}

std::set<std::wstring> StoreChanges::take() {
    DWORD size = 0;
    check_win(GetOverlappedResult(directory_handle_.get(), &change_, &size, FALSE), L"io", L"读取存档变化失败");
    std::set<std::wstring> names;
    if (!size) {
        for (const auto& file : encrypted_files(directory_)) names.insert(record_name(file).value());
    } else {
        for (DWORD at = 0;;) {
            const auto& change = *reinterpret_cast<const FILE_NOTIFY_INFORMATION*>(notices_.data() + at);
            if (change.Action == FILE_ACTION_ADDED || change.Action == FILE_ACTION_RENAMED_NEW_NAME ||
                change.Action == FILE_ACTION_MODIFIED) {
                const auto name = record_name(std::wstring_view(change.FileName, change.FileNameLength / sizeof(wchar_t)));
                if (name) names.insert(*name);
            }
            if (!change.NextEntryOffset) break;
            at += change.NextEntryOffset;
        }
    }
    watch();
    return names;
}

std::wstring Storage::lock_name() const {
    return L"Local\\" + service_ + L".Storage";
}

Key Storage::master_key() const {
    if (auto key = read_credential(service_)) return *key;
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

StoreRecord Storage::read_record(std::wstring_view name, const std::optional<Key>& key) const {
    const auto data = read_file(record(name, true));
    if (!data) return {};
    require(key.has_value(), L"crypto", L"找不到 Windows 凭据中的主密钥");
    StoreRecord result{nil(), 1, 0, true};
    const auto bytes = std::span<const BYTE>(*data);
    auto encrypted = bytes;
    auto aad = winrt::to_string(name);
    if (bytes.size() >= header_size && std::equal(version_magic.begin(), version_magic.end(), bytes.begin())) {
        const auto header = bytes.first(header_size);
        std::memcpy(&result.revision, header.data() + version_magic.size(), sizeof(result.revision));
        std::memcpy(&result.writer, header.data() + version_magic.size() + sizeof(result.revision), sizeof(result.writer));
        result.present = header.back() != 0;
        require(result.revision > 0 && result.revision <= max_store_revision && header.back() <= 1,
                L"crypto", L"存档修订头无效");
        aad = record_aad(name, header);
        encrypted = bytes.subspan(header_size);
    }
    const auto plain = decrypt(*key, aad, encrypted);
    JsonValue value{nullptr};
    require(JsonValue::TryParse(winrt::to_hstring(std::string_view(
                reinterpret_cast<const char*>(plain.data()), plain.size())), value),
            L"crypto", L"加密存档不是有效 JSON");
    if (result.present) result.value = value;
    return result;
}

StoreRecord Storage::get_versioned(std::wstring_view name) const {
    const StorageLock lock(lock_name());
    return read_record(name, read_credential(service_));
}

IJsonValue Storage::get(std::wstring_view name, bool secret) {
    if (secret) return get_versioned(name).value;
    const auto data = read_file(record(name, false));
    return data ? parse(std::string(data->begin(), data->end())) : nil();
}

std::optional<uint64_t> Storage::commit(std::wstring_view name, std::optional<uint64_t> expected,
                                        const IJsonValue& value, bool present) {
    const StorageLock lock(lock_name());
    const auto current_key = read_credential(service_);
    const auto current = read_record(name, current_key);
    if (expected && *expected != current.revision) return std::nullopt;
    require(current.revision < max_store_revision, L"io", L"存档修订号已经用尽");
    const auto revision = current.revision + 1;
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
    atomic_write(record(name, true), data);
    if (name == L"core_state" && value.ValueType() == JsonValueType::Object &&
        value.GetObject().GetNamedValue(L"storageReset", nil()).ValueType() == JsonValueType::Object)
        fs::remove(root_ / reset_file);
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

JsonArray Storage::list() const {
    const StorageLock lock(lock_name());
    std::vector<std::wstring> names;
    const auto key = read_credential(service_);
    for (const auto& file : encrypted_files(root_ / L"store")) {
        const auto name = record_name(file).value();
        if (read_record(name, key).present) names.push_back(name);
    }
    std::sort(names.begin(), names.end());
    JsonArray result;
    for (const auto& name : names) result.Append(str(name));
    return result;
}

bool Storage::written_externally(std::wstring_view name) const {
    const auto path = record(name, true);
    winrt::file_handle file(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE,
        nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
    if (!file) {
        check_win(GetLastError() == ERROR_FILE_NOT_FOUND, L"io", L"打开变更存档失败");
        return false;
    }
    std::array<BYTE, header_size> header{};
    DWORD size = 0;
    check_win(ReadFile(file.get(), header.data(), static_cast<DWORD>(header.size()), &size, nullptr),
              L"io", L"读取存档修订头失败");
    if (size != header.size() || !std::equal(version_magic.begin(), version_magic.end(), header.begin()))
        return true;
    DWORD writer = 0;
    std::memcpy(&writer, header.data() + version_magic.size() + sizeof(uint64_t), sizeof(writer));
    return writer != GetCurrentProcessId();
}

IJsonValue Storage::get_cache(std::wstring_view name) const {
    const StorageLock lock(lock_name());
    return read_record(name, read_credential(service_)).value;
}

void Storage::set_cache(std::wstring_view name, const IJsonValue& value) {
    const StorageLock lock(lock_name());
    const auto plain = utf8(value);
    atomic_write(record(name, true), encrypt(master_key(), random_nonce(), winrt::to_string(name),
        {reinterpret_cast<const BYTE*>(plain.data()), plain.size()}));
}

void Storage::recover() {
    const StorageLock lock(lock_name());
    const auto active = encrypted_files(root_ / L"store");
    const auto cached = encrypted_files(root_ / L"tray/store");
    if (active.empty() && cached.empty()) return;
    std::string_view reason;
    std::optional<Key> key;
    bool replace_key = false;
    try {
        key = read_credential(service_);
    } catch (const HostError& error) {
        if (std::wstring_view(error.code) != L"crypto") throw;
        replace_key = true;
        reason = "corrupt";
    }
    if (!replace_key) {
        if (!key) reason = "key-missing";
        else try {
            for (const auto& file : active) read_record(record_name(file).value(), key);
        } catch (const HostError& error) {
            if (std::wstring_view(error.code) != L"crypto") throw;
            reason = "corrupt";
        }
    }
    if (reason.empty()) return;

    GUID id{};
    winrt::check_hresult(CoCreateGuid(&id));
    wchar_t guid[40]{};
    StringFromGUID2(id, guid, static_cast<int>(std::size(guid)));
    const auto quarantine = root_ / L"storage-quarantine" / guid;
    const auto move = [&](const std::vector<fs::path>& files) {
        for (const auto& file : files) {
            const auto target = quarantine / file.lexically_relative(root_);
            fs::create_directories(target.parent_path());
            check_win(MoveFileExW(file.c_str(), target.c_str(), MOVEFILE_WRITE_THROUGH), L"io", L"隔离旧密文失败");
        }
    };
    atomic_write(root_ / reset_file, reason);
    move(active);
    move(cached);
    if (replace_key) {
        Key replacement{};
        random_bytes(replacement);
        write_credential(service_, replacement);
    }
}

std::optional<std::wstring> Storage::pending_reset() const {
    const auto data = read_file(root_ / reset_file);
    if (!data) return std::nullopt;
    return std::wstring(data->begin(), data->end());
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
