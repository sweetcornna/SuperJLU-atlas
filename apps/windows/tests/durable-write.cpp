#include "common.h"

namespace {
std::vector<int> calls;
bool fail_flush;

BOOL flush(HANDLE file) {
    calls.push_back(1);
    if (!fail_flush) return FlushFileBuffers(file);
    SetLastError(ERROR_WRITE_FAULT);
    return FALSE;
}

BOOL replace(LPCWSTR from, LPCWSTR to, DWORD flags) {
    calls.push_back(2);
    return MoveFileExW(from, to, flags);
}
}

// Exercise production atomic_write with the same Windows calls, observe their order
// and inject a failed flush at the system-call boundary.
#define FlushFileBuffers flush
#undef MoveFileExW
#define MoveFileExW replace
#include "../src/common.cpp"
#undef MoveFileExW
#undef FlushFileBuffers

void test_durable_write(const atlas::fs::path& directory) {
    using namespace atlas;
    const auto path = directory / L"flush-order.bin";
    calls.clear();
    atomic_write(path, "old");
    require(calls == std::vector{1, 2}, L"test", L"R3W-10: replace preceded durable flush");
    calls.clear();
    fail_flush = true;
    bool rejected = false;
    try {
        atomic_write(path, "new");
    } catch (const HostError&) {
        rejected = true;
    }
    require(rejected && calls == std::vector{1}, L"test", L"R3W-10: replaced after failed flush");
    require(read_file(path) == Bytes{'o', 'l', 'd'}, L"test", L"R3W-10: lost existing record");
    fail_flush = false;
}
