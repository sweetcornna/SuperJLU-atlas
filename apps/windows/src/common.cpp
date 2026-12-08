#include "common.h"

#include <shlobj.h>
#include <wincrypt.h>

#include <algorithm>
#include <chrono>
#include <limits>
#include <thread>

namespace atlas {
[[noreturn]] void fail(const wchar_t* code, std::wstring message) {
    throw HostError{code, std::move(message)};
}

void require(bool condition, const wchar_t* code, const wchar_t* message) {
    if (!condition) fail(code, message);
}

void check_win(bool success, const wchar_t* code, const wchar_t* operation) {
    if (!success) {
        const DWORD error = GetLastError();
        fail(code, std::wstring(operation) + L" (" + std::to_wstring(error) + L")");
    }
}

JsonObject object(std::initializer_list<std::pair<std::wstring_view, IJsonValue>> fields) {
    JsonObject result;
    for (const auto& [key, value] : fields) result.Insert(hstring(key), value);
    return result;
}

JsonArray array(std::initializer_list<IJsonValue> values) {
    JsonArray result;
    for (const auto& value : values) result.Append(value);
    return result;
}

IJsonValue arg(const JsonArray& args, uint32_t index) {
    return index < args.Size() ? args.GetAt(index) : IJsonValue(nil());
}

IJsonValue parse(std::string_view input) {
    return JsonValue::Parse(winrt::to_hstring(input));
}

std::wstring get_env(const wchar_t* name) {
    const DWORD capacity = GetEnvironmentVariableW(name, nullptr, 0);
    if (!capacity) return {};
    std::wstring result(capacity, L'\0');
    result.resize(GetEnvironmentVariableW(name, result.data(), capacity));
    return result;
}

static fs::path known_folder(REFKNOWNFOLDERID id) {
    PWSTR raw = nullptr;
    winrt::check_hresult(SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, nullptr, &raw));
    const auto free = [](wchar_t* p) { CoTaskMemFree(p); };
    const std::unique_ptr<wchar_t, decltype(free)> path(raw, free);
    return path.get();
}

fs::path local_data() {
    return known_folder(FOLDERID_LocalAppData) / L"SuperJLU" / L"Atlas";
}

fs::path headless_profile(const fs::path& account, DWORD session, std::wstring_view station, std::wstring_view desktop) {
    const auto component = [](std::wstring_view name) {
        constexpr wchar_t hex[] = L"0123456789abcdef";
        std::wstring encoded;
        for (const auto ch : name) {
            for (int shift : {12, 8, 4, 0}) encoded += hex[(ch >> shift) & 15];
        }
        return encoded;
    };
    return account / L"EBWebView-headless" / std::to_wstring(session) / component(station) / component(desktop);
}

fs::path legacy_root() {
    const auto config = get_env(L"XDG_CONFIG_HOME");
    return (config.empty() ? known_folder(FOLDERID_Profile) / L".config" : fs::path(config)) /
           L"jlu-toolkit";
}

Bytes unbase64(std::wstring_view input) {
    if (input.empty()) return {};
    constexpr DWORD flags = CRYPT_STRING_BASE64 | CRYPT_STRING_STRICT;
    DWORD size = 0;
    check_win(CryptStringToBinaryW(input.data(), static_cast<DWORD>(input.size()), flags,
                                   nullptr, &size, nullptr, nullptr), L"denied", L"无效的 base64");
    Bytes bytes(size);
    check_win(CryptStringToBinaryW(input.data(), static_cast<DWORD>(input.size()), flags,
                                   bytes.data(), &size, nullptr, nullptr), L"denied", L"无效的 base64");
    bytes.resize(size);
    return bytes;
}

std::wstring base64(std::span<const BYTE> bytes) {
    if (bytes.empty()) return {};
    constexpr DWORD flags = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
    DWORD size = 0;
    check_win(CryptBinaryToStringW(bytes.data(), static_cast<DWORD>(bytes.size()), flags,
                                   nullptr, &size), L"io", L"base64 编码失败");
    std::wstring result(size, L'\0');
    check_win(CryptBinaryToStringW(bytes.data(), static_cast<DWORD>(bytes.size()), flags,
                                   result.data(), &size), L"io", L"base64 编码失败");
    result.resize(size);
    return result;
}

std::string utf8(const IJsonValue& value) {
    return winrt::to_string(value.Stringify());
}

Bytes read_handle(HANDLE handle, std::optional<uint64_t> max) {
    LARGE_INTEGER size{};
    check_win(GetFileSizeEx(handle, &size), L"io", L"读取文件大小失败");
    const auto limit = max.value_or(std::numeric_limits<size_t>::max());
    require(static_cast<uint64_t>(size.QuadPart) <= limit, L"denied", L"文件超过允许的大小");
    Bytes bytes(static_cast<size_t>(size.QuadPart));
    size_t offset = 0;
    while (offset < bytes.size()) {
        DWORD count = 0;
        const auto remaining = static_cast<DWORD>(std::min<size_t>(bytes.size() - offset, MAXDWORD));
        check_win(ReadFile(handle, bytes.data() + offset, remaining, &count, nullptr),
                  L"io", L"读取文件失败");
        require(count != 0, L"io", L"文件在读取时发生变化");
        offset += count;
    }
    return bytes;
}

std::optional<Bytes> read_file(const fs::path& path, std::optional<uint64_t> max) {
    winrt::file_handle file(CreateFileW(path.c_str(), GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
    if (!file) {
        const auto error = GetLastError();
        if (error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) return std::nullopt;
        fail(L"io", L"打开文件失败 (" + std::to_wstring(error) + L") " + path.native());
    }
    return read_handle(file.get(), max);
}

void write_all(HANDLE handle, std::span<const BYTE> data) {
    while (!data.empty()) {
        DWORD count = 0;
        const auto size = static_cast<DWORD>(std::min<size_t>(data.size(), MAXDWORD));
        check_win(WriteFile(handle, data.data(), size, &count, nullptr), L"io", L"写文件失败");
        require(count != 0, L"io", L"文件写入中断");
        data = data.subspan(count);
    }
}

void move_file(const fs::path& source, const fs::path& target, DWORD flags) {
    for (auto delay = 10; ; delay *= 2) {
        if (MoveFileExW(source.c_str(), target.c_str(), flags | MOVEFILE_WRITE_THROUGH)) return;
        const auto error = GetLastError();
        if (delay > 80 || (error != ERROR_ACCESS_DENIED && error != ERROR_SHARING_VIOLATION))
            fail(L"io", L"替换文件失败 (" + std::to_wstring(error) + L") " + target.native());
        std::this_thread::sleep_for(std::chrono::milliseconds(delay));
    }
}

void atomic_write(const fs::path& file, std::span<const BYTE> bytes) {
    fs::create_directories(file.parent_path());
    GUID id{};
    winrt::check_hresult(CoCreateGuid(&id));
    wchar_t suffix[40]{};
    StringFromGUID2(id, suffix, static_cast<int>(std::size(suffix)));
    fs::path temp = file;
    temp += suffix;
    winrt::file_handle output(CreateFileW(temp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                                          FILE_ATTRIBUTE_NORMAL, nullptr));
    check_win(static_cast<bool>(output), L"io", L"创建临时文件失败");
    try {
        write_all(output.get(), bytes);
        check_win(FlushFileBuffers(output.get()), L"io", L"将临时文件写入磁盘失败");
        output.close();
        move_file(temp, file, MOVEFILE_REPLACE_EXISTING);
    } catch (...) {
        output.close();
        DeleteFileW(temp.c_str());
        throw;
    }
}

void atomic_write(const fs::path& file, std::string_view text) {
    atomic_write(file, {reinterpret_cast<const BYTE*>(text.data()), text.size()});
}
}  // namespace atlas
