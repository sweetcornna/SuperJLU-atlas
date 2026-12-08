#include "common.h"

namespace {
std::vector<int> calls;
bool fail_flush;
std::vector<DWORD> replace_errors;

BOOL flush(HANDLE file) {
    calls.push_back(1);
    if (!fail_flush) return FlushFileBuffers(file);
    SetLastError(ERROR_WRITE_FAULT);
    return FALSE;
}

BOOL replace(LPCWSTR from, LPCWSTR to, DWORD flags) {
    calls.push_back(2);
    if (!replace_errors.empty()) {
        const auto error = replace_errors.front();
        replace_errors.erase(replace_errors.begin());
        SetLastError(error);
        return FALSE;
    }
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

    calls.clear();
    replace_errors = {ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION};
    atomic_write(path, "new");
    require(calls == std::vector{1, 2, 2, 2} && read_file(path) == Bytes{'n', 'e', 'w'},
            L"test", L"R6W-2: transient replacement failure lost the write");

    calls.clear();
    replace_errors = {ERROR_DISK_FULL};
    rejected = false;
    try {
        atomic_write(path, "other");
    } catch (const HostError& error) {
        rejected = error.message.find(path.native()) != std::wstring::npos;
    }
    require(rejected && calls == std::vector{1, 2} && read_file(path) == Bytes{'n', 'e', 'w'},
            L"test", L"R6W-2: permanent replacement error must report the target");
}
