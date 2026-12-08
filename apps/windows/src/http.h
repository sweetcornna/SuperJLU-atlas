#pragma once
#include "common.h"
#include <chrono>

namespace atlas {
using SteadyClock = std::chrono::steady_clock;
bool allowed_host(std::wstring_view host);
JsonObject http_request(const JsonObject& request, std::optional<uint16_t> simulator_port, SteadyClock::time_point started);
}  // namespace atlas
