#pragma once
#include "common.h"
#include <WebView2.h>

namespace atlas {
inline constexpr std::wstring_view origin = L"https://app.superjlu.invalid/";
void serve_resource(ICoreWebView2Environment* environment, ICoreWebView2WebResourceRequestedEventArgs* args);
}  // namespace atlas
