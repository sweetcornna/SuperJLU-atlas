#include <windows.h>
#include <shlwapi.h>

#include "assets.h"
#include <algorithm>

namespace atlas {
namespace {
struct Asset {
    std::wstring_view route;
    WORD resource;
};
#include "assets.generated.h"

const wchar_t* content_type(std::wstring_view path) {
    if (path.ends_with(L".html")) return L"text/html; charset=utf-8";
    if (path.ends_with(L".js") || path.ends_with(L".mjs")) return L"text/javascript; charset=utf-8";
    if (path.ends_with(L".css")) return L"text/css; charset=utf-8";
    if (path.ends_with(L".json") || path.ends_with(L".map")) return L"application/json";
    if (path.ends_with(L".svg")) return L"image/svg+xml";
    if (path.ends_with(L".png")) return L"image/png";
    if (path.ends_with(L".jpg") || path.ends_with(L".jpeg")) return L"image/jpeg";
    if (path.ends_with(L".webp")) return L"image/webp";
    if (path.ends_with(L".ico")) return L"image/x-icon";
    if (path.ends_with(L".woff2")) return L"font/woff2";
    if (path.ends_with(L".wasm")) return L"application/wasm";
    return L"application/octet-stream";
}

constexpr wchar_t csp[] =
    L"\r\nContent-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    L"img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; "
    L"frame-ancestors 'none'; form-action 'none'\r\nX-Content-Type-Options: nosniff";
}  // namespace

void serve_resource(ICoreWebView2Environment* environment, ICoreWebView2WebResourceRequestedEventArgs* args) {
    winrt::com_ptr<ICoreWebView2WebResourceRequest> request;
    winrt::check_hresult(args->get_Request(request.put()));
    LPWSTR raw = nullptr;
    winrt::check_hresult(request->get_Uri(&raw));
    const auto free = [](wchar_t* text) { CoTaskMemFree(text); };
    const std::unique_ptr<wchar_t, decltype(free)> uri(raw, free);
    auto url = std::wstring_view(uri.get());
    winrt::com_ptr<ICoreWebView2WebResourceResponse> response;
    if (!url.starts_with(origin)) {
        winrt::check_hresult(environment->CreateWebResourceResponse(nullptr, 403, L"Forbidden", L"", response.put()));
    } else {
        url.remove_prefix(origin.size() - 1);
        const auto path = url.substr(0, url.find_first_of(L"?#"));
        const auto route = path == L"/" ? L"/index.html" : path;
        const auto item = std::find_if(std::begin(assets), std::end(assets),
                                       [&](const Asset& asset) { return asset.route == route; });
        if (item == std::end(assets)) {
            winrt::check_hresult(environment->CreateWebResourceResponse(nullptr, 404, L"Not Found",
                                                                        L"", response.put()));
        } else {
            const auto module = GetModuleHandleW(nullptr);
            const auto resource = FindResourceW(module, MAKEINTRESOURCEW(item->resource), RT_RCDATA);
            check_win(resource != nullptr, L"io", L"查找内嵌页面失败");
            const auto loaded = LoadResource(module, resource);
            check_win(loaded != nullptr, L"io", L"加载内嵌页面失败");
            const auto body = static_cast<const BYTE*>(LockResource(loaded));
            winrt::com_ptr<IStream> stream;
            stream.attach(SHCreateMemStream(body, SizeofResource(module, resource)));
            require(static_cast<bool>(stream), L"io", L"读取内嵌页面失败");
            const std::wstring headers = std::wstring(L"Content-Type: ") + content_type(route) + csp;
            winrt::check_hresult(environment->CreateWebResourceResponse(stream.get(), 200, L"OK",
                                                                        headers.c_str(), response.put()));
        }
    }
    winrt::check_hresult(args->put_Response(response.get()));
}
}  // namespace atlas
