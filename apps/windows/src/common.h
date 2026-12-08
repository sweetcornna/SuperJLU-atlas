#pragma once
#include <windows.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Data.Json.h>

#include <filesystem>
#include <initializer_list>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace atlas {
namespace fs = std::filesystem;
using namespace winrt::Windows::Data::Json;
using winrt::hstring;
using Bytes = std::vector<BYTE>;

struct HostError {
    const wchar_t* code;
    std::wstring message;
};

[[noreturn]] void fail(const wchar_t* code, std::wstring message);
void require(bool condition, const wchar_t* code, const wchar_t* message);
void check_win(bool success, const wchar_t* code, const wchar_t* operation);
inline JsonValue nil() { return JsonValue::CreateNullValue(); }
inline IJsonValue str(std::wstring_view s) { return JsonValue::CreateStringValue(hstring(s)); }
inline IJsonValue num(double n) { return JsonValue::CreateNumberValue(n); }
inline IJsonValue boolean(bool b) { return JsonValue::CreateBooleanValue(b); }
JsonObject object(std::initializer_list<std::pair<std::wstring_view, IJsonValue>> fields);
JsonArray array(std::initializer_list<IJsonValue> values);
IJsonValue arg(const JsonArray& args, uint32_t index);
IJsonValue parse(std::string_view utf8);
std::wstring get_env(const wchar_t* name);
fs::path local_data();
fs::path headless_profile(const fs::path& account, DWORD session, std::wstring_view station, std::wstring_view desktop);
fs::path legacy_root();
Bytes unbase64(std::wstring_view text);
std::wstring base64(std::span<const BYTE> bytes);
std::string utf8(const IJsonValue& value);
std::optional<Bytes> read_file(const fs::path& path, std::optional<uint64_t> max = {});
Bytes read_handle(HANDLE handle, std::optional<uint64_t> max = {});
void write_all(HANDLE handle, std::span<const BYTE> data);
void move_file(const fs::path& source, const fs::path& target, DWORD flags);
void atomic_write(const fs::path& file, std::span<const BYTE> bytes);
void atomic_write(const fs::path& file, std::string_view text);
}  // namespace atlas
