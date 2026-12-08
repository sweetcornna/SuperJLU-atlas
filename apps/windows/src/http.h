#pragma once
#include "common.h"
#include <chrono>

namespace atlas {
using SteadyClock = std::chrono::steady_clock;
bool allowed_host(std::wstring_view host, bool debug);
JsonObject http_request(const JsonObject& request, bool debug, SteadyClock::time_point started);
}  // namespace atlas
