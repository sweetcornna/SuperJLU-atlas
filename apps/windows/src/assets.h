#pragma once
#include <windows.h>
#include <ole2.h>

#include <WebView2.h>
#include "common.h"

namespace atlas {
inline constexpr std::wstring_view origin = L"https://app.superjlu.invalid/";
void serve_resource(ICoreWebView2Environment* environment, ICoreWebView2WebResourceRequestedEventArgs* args,
                    std::optional<uint16_t> test_port);
}  // namespace atlas
