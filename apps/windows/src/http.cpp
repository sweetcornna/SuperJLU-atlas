#include "http.h"
#include "allowlist.generated.h"

#include <winhttp.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>

namespace atlas {
namespace {
using Internet = std::unique_ptr<void, decltype(&WinHttpCloseHandle)>;

[[noreturn]] void http_error(DWORD error, const wchar_t* context) {
    const wchar_t* code = L"network";
    if (error == ERROR_WINHTTP_TIMEOUT) code = L"timeout";
    if (error == ERROR_WINHTTP_SECURE_FAILURE || error == ERROR_WINHTTP_CLIENT_AUTH_CERT_NEEDED)
        code = L"tls";
    fail(code, std::wstring(context) + L" (" + std::to_wstring(error) + L")");
}

void check_http(bool success, const wchar_t* context) {
    if (!success) http_error(GetLastError(), context);
}

std::wstring lowercase(std::wstring_view input) {
    std::wstring result(input);
    for (auto& ch : result) {
        if (ch >= L'A' && ch <= L'Z') ch += L'a' - L'A';
    }
    return result;
}

class AsyncRequest {
public:
    AsyncRequest(Internet request, SteadyClock::time_point deadline)
        : deadline_(deadline), request_(std::move(request)) {
        check_win(static_cast<bool>(completed_) && static_cast<bool>(closed_), L"io", L"创建 HTTP 事件失败");
        const DWORD_PTR context = reinterpret_cast<DWORD_PTR>(this);
        check_http(WinHttpSetOption(handle(), WINHTTP_OPTION_CONTEXT_VALUE,
                    const_cast<DWORD_PTR*>(&context), sizeof(context)), L"设置 HTTP 请求上下文失败");
        check_http(WinHttpSetStatusCallback(handle(), callback,
                    WINHTTP_CALLBACK_FLAG_HANDLES | WINHTTP_CALLBACK_FLAG_ALL_COMPLETIONS, 0)
                    != WINHTTP_INVALID_STATUS_CALLBACK, L"设置 HTTP 回调失败");
    }

    ~AsyncRequest() {
        request_.reset();
        WaitForSingleObject(closed_.get(), INFINITE);
    }

    HINTERNET handle() const { return request_.get(); }

    DWORD wait(bool accepted) {
        if (!accepted && GetLastError() != ERROR_IO_PENDING) http_error(GetLastError(), L"HTTP 请求失败");
        const auto left = std::chrono::ceil<std::chrono::milliseconds>(deadline_ - SteadyClock::now()).count();
        if (left <= 0) http_error(ERROR_WINHTTP_TIMEOUT, L"HTTP 整体超时");
        const auto result = WaitForSingleObject(completed_.get(), static_cast<DWORD>(left));
        if (result == WAIT_TIMEOUT) http_error(ERROR_WINHTTP_TIMEOUT, L"HTTP 整体超时");
        check_win(result == WAIT_OBJECT_0, L"io", L"等待 HTTP 请求失败");
        if (error_) http_error(error_, L"HTTP 请求失败");
        return count_;
    }

    void read(Bytes& body, uint64_t max_bytes) {
        for (;;) {
            const DWORD count = wait(WinHttpReadData(handle(), chunk_.data(),
                                                   static_cast<DWORD>(chunk_.size()), nullptr));
            if (!count) break;
            require(count <= max_bytes - body.size(), L"io", L"解压后 HTTP 响应超出字节上限");
            body.insert(body.end(), chunk_.begin(), chunk_.begin() + count);
        }
    }

private:
    static void CALLBACK callback(HINTERNET, DWORD_PTR context, DWORD status, void* info, DWORD size) {
        auto* self = reinterpret_cast<AsyncRequest*>(context);
        if (!self) return;
        switch (status) {
        case WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING:
            SetEvent(self->closed_.get());
            return;
        case WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE:
        case WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE:
        case WINHTTP_CALLBACK_STATUS_READ_COMPLETE:
        case WINHTTP_CALLBACK_STATUS_REQUEST_ERROR:
            self->count_ = size;
            self->error_ = status == WINHTTP_CALLBACK_STATUS_REQUEST_ERROR
                ? static_cast<WINHTTP_ASYNC_RESULT*>(info)->dwError : ERROR_SUCCESS;
            SetEvent(self->completed_.get());
        }
    }

    SteadyClock::time_point deadline_;
    winrt::handle completed_{CreateEventW(nullptr, FALSE, FALSE, nullptr)};
    winrt::handle closed_{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    DWORD error_ = 0;
    DWORD count_ = 0;
    std::array<BYTE, 32768> chunk_{};
    Internet request_;
};

JsonArray response_headers(HINTERNET request) {
    DWORD size = 0;
    WinHttpQueryHeaders(request, WINHTTP_QUERY_RAW_HEADERS_CRLF, WINHTTP_HEADER_NAME_BY_INDEX,
                       nullptr, &size, WINHTTP_NO_HEADER_INDEX);
    check_http(GetLastError() == ERROR_INSUFFICIENT_BUFFER, L"查询 HTTP 响应头长度失败");
    std::wstring raw(size / sizeof(wchar_t), L'\0');
    check_http(WinHttpQueryHeaders(request, WINHTTP_QUERY_RAW_HEADERS_CRLF, WINHTTP_HEADER_NAME_BY_INDEX,
                                  raw.data(), &size, WINHTTP_NO_HEADER_INDEX), L"查询 HTTP 响应头失败");
    raw.resize(size / sizeof(wchar_t));
    const auto status_line = raw.find(L"\r\n");
    JsonArray headers;
    if (status_line == raw.npos) return headers;
    std::wstring_view lines(raw);
    lines.remove_prefix(status_line + 2);
    while (!lines.empty()) {
        const auto end = lines.find(L"\r\n");
        const auto line = lines.substr(0, end);
        const auto colon = line.find(L':');
        if (colon != line.npos) {
            auto value = line.substr(colon + 1);
            const auto first = value.find_first_not_of(L" \t");
            const auto last = value.find_last_not_of(L" \t");
            value = first == value.npos ? std::wstring_view{} : value.substr(first, last - first + 1);
            headers.Append(array({str(lowercase(line.substr(0, colon))), str(value)}));
        }
        if (end == lines.npos) break;
        lines.remove_prefix(end + 2);
    }
    return headers;
}

HINTERNET session(bool simulator) {
    // The session owns the process-wide connection pool. Windows releases it at process exit,
    // after stopping workers that may still have requests in flight.
    static const auto handle = WinHttpOpen(nullptr, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
        WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, WINHTTP_FLAG_ASYNC);
    static const auto loopback = WinHttpOpen(nullptr, WINHTTP_ACCESS_TYPE_NO_PROXY,
        WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, WINHTTP_FLAG_ASYNC);
    const auto selected = simulator ? loopback : handle;
    check_http(selected != nullptr, L"初始化 WinHTTP 失败");
    return selected;
}

bool header_name(std::wstring_view name) {
    constexpr std::wstring_view tokens =
        L"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&'*+-.^`_|~";
    return !name.empty() && name.find_first_not_of(tokens) == name.npos;
}
}  // namespace

bool allowed_host(std::wstring_view host) {
    const auto name = lowercase(host);
    return std::any_of(atlas_hosts.begin(), atlas_hosts.end(), [&](auto rule) {
        return rule.starts_with(L"*.") ? (name.size() > rule.size() - 1 && name.ends_with(rule.substr(1)))
                                        : name == rule;
    });
}

JsonObject http_request(const JsonObject& input, std::optional<uint16_t> simulator_port,
                        SteadyClock::time_point started) {
    const auto url = input.GetNamedString(L"url");
    require(std::wstring_view(url).find(L'\0') == std::wstring_view::npos, L"denied", L"无效的 URL");
    const auto method = input.GetNamedString(L"method");
    require(method == L"GET" || method == L"POST" || method == L"HEAD",
            L"denied", L"不支持的 HTTP 方法");
    URL_COMPONENTSW parts{};
    parts.dwStructSize = sizeof(parts);
    parts.dwHostNameLength = parts.dwUrlPathLength = parts.dwExtraInfoLength =
        parts.dwUserNameLength = parts.dwPasswordLength = DWORD(-1);
    require(WinHttpCrackUrl(url.c_str(), url.size(), 0, &parts) &&
            (parts.nScheme == INTERNET_SCHEME_HTTP || parts.nScheme == INTERNET_SCHEME_HTTPS) &&
            parts.dwUserNameLength == 0 && parts.dwPasswordLength == 0 &&
            parts.lpszHostName,
            L"denied", L"HTTP 目标不在允许名单中");
    const std::wstring host(parts.lpszHostName, parts.dwHostNameLength);
    require(simulator_port ? (host == L"127.0.0.1" && parts.nPort == *simulator_port &&
                              parts.nScheme == INTERNET_SCHEME_HTTP) : allowed_host(host),
            L"denied", L"HTTP 目标不在允许名单中");
    std::wstring path = parts.dwUrlPathLength
        ? std::wstring(parts.lpszUrlPath, parts.dwUrlPathLength) : L"/";
    if (parts.dwExtraInfoLength) {
        const std::wstring_view extra(parts.lpszExtraInfo, parts.dwExtraInfoLength);
        path.append(extra.substr(0, extra.find(L'#')));
    }
    if (const auto fragment = path.find(L'#'); fragment != path.npos) path.resize(fragment);

    const double timeout = input.GetNamedNumber(L"timeoutMs");
    require(timeout > 0 && timeout <= INT_MAX, L"denied", L"无效的 HTTP 超时时间");
    const auto deadline = started + std::chrono::milliseconds(static_cast<int>(timeout));
    if (deadline <= SteadyClock::now()) http_error(ERROR_WINHTTP_TIMEOUT, L"HTTP 整体超时");
    const auto max_bytes = input.GetNamedNumber(L"maxBytes", 24 * 1024 * 1024);
    require(max_bytes >= 0 && max_bytes <= 9007199254740991.0 && std::trunc(max_bytes) == max_bytes,
            L"denied", L"无效的 HTTP 响应字节上限");
    Internet connection(WinHttpConnect(session(simulator_port.has_value()), host.c_str(), parts.nPort, 0), WinHttpCloseHandle);
    check_http(static_cast<bool>(connection), L"创建 HTTP 连接失败");
    const DWORD flags = parts.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0;
    Internet request(WinHttpOpenRequest(connection.get(), method.c_str(), path.c_str(), nullptr,
                         WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags), WinHttpCloseHandle);
    check_http(static_cast<bool>(request), L"创建 HTTP 请求失败");
    DWORD disabled = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES;
    check_http(WinHttpSetOption(request.get(), WINHTTP_OPTION_DISABLE_FEATURE, &disabled, sizeof(disabled)),
               L"禁用 HTTP Cookie 和重定向失败");
    DWORD decompression = WINHTTP_DECOMPRESSION_FLAG_ALL;
    check_http(WinHttpSetOption(request.get(), WINHTTP_OPTION_DECOMPRESSION, &decompression, sizeof(decompression)),
               L"启用 HTTP 响应解压失败");
    DWORD auto_logon = WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH;
    check_http(WinHttpSetOption(request.get(), WINHTTP_OPTION_AUTOLOGON_POLICY, &auto_logon, sizeof(auto_logon)),
               L"禁用自动发送 Windows 凭据失败");

    std::wstring headers;
    for (const auto& row : input.GetNamedArray(L"headers")) {
        const auto pair = row.GetArray();
        const auto name = pair.GetStringAt(0);
        const auto value = pair.GetStringAt(1);
        require(pair.Size() == 2 && header_name(name) &&
                std::wstring_view(value).find_first_of(std::wstring_view(L"\r\n\0", 3)) == std::wstring_view::npos,
                L"denied", L"无效的 HTTP 请求头");
        headers.append(name).append(L": ").append(value).append(L"\r\n");
    }
    const auto given_body = input.GetNamedValue(L"body", nil());
    auto body = given_body.ValueType() == JsonValueType::Null ? Bytes{} : unbase64(given_body.GetString());

    AsyncRequest operation(std::move(request), deadline);
    operation.wait(WinHttpSendRequest(operation.handle(), headers.empty() ? nullptr : headers.c_str(),
        static_cast<DWORD>(headers.size()), body.empty() ? nullptr : body.data(),
        static_cast<DWORD>(body.size()), static_cast<DWORD>(body.size()),
        reinterpret_cast<DWORD_PTR>(&operation)));
    operation.wait(WinHttpReceiveResponse(operation.handle(), nullptr));
    const auto headers_at = SteadyClock::now();
    DWORD status = 0;
    DWORD status_size = sizeof(status);
    check_http(WinHttpQueryHeaders(operation.handle(), WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
        WINHTTP_HEADER_NAME_BY_INDEX, &status, &status_size, WINHTTP_NO_HEADER_INDEX), L"查询 HTTP 状态失败");
    const auto received = response_headers(operation.handle());
    Bytes response;
    if (method != L"HEAD" && status != 204 && status != 304) {
        unsigned compressed = 0;
        for (const auto& header : received) {
            const auto pair = header.GetArray();
            if (pair.GetStringAt(0) != L"content-encoding") continue;
            const auto value = lowercase(pair.GetStringAt(1));
            if (value == L"identity") continue;
            require((value == L"gzip" || value == L"deflate") && ++compressed == 1,
                    L"io", L"WinHTTP 不支持该响应的压缩编码");
        }
        operation.read(response, static_cast<uint64_t>(max_bytes));
    }
    using Milliseconds = std::chrono::duration<double, std::milli>;
    return object({
        {L"status", num(status)}, {L"url", str(url)}, {L"headers", received}, {L"body", str(base64(response))},
        {L"timing", object({{L"ttfbMs", num(Milliseconds(headers_at - started).count())},
                            {L"totalMs", num(Milliseconds(SteadyClock::now() - started).count())}})}
    });
}
}  // namespace atlas
