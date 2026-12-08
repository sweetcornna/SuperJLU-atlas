#include "common.h"
#include "http.h"
#include "storage.h"

#include <algorithm>
#include <iostream>

using namespace atlas;
void test_durable_write(const fs::path& directory);
void test_tray_state(const fs::path& directory);
void test_r7_storage(std::wstring_view bug, const fs::path& directory);
void test_r9_tray(std::wstring_view bug, const fs::path& directory);

static void expect(bool pass, const wchar_t* message) {
    require(pass, L"test", message);
}

static Bytes hex(std::wstring_view input) {
    Bytes bytes;
    for (size_t index = 0; index < input.size(); index += 2)
        bytes.push_back(static_cast<BYTE>(std::stoul(std::wstring(input.substr(index, 2)), nullptr, 16)));
    return bytes;
}

static std::string text(const Bytes& bytes) {
    return {bytes.begin(), bytes.end()};
}

static void vectors(const fs::path& file, const fs::path& output) {
    const auto data = read_file(file);
    expect(data.has_value(), L"Missing JLUT1 vectors");
    for (const auto& item : parse(text(*data)).GetArray()) {
        const auto v = item.GetObject();
        const auto name = winrt::to_string(v.GetNamedString(L"name"));
        Key key{};
        Nonce nonce{};
        const auto raw_key = hex(v.GetNamedString(L"key"));
        const auto raw_nonce = hex(v.GetNamedString(L"nonce"));
        expect(raw_key.size() == key.size() && raw_nonce.size() == nonce.size(), L"Invalid vector");
        std::copy(raw_key.begin(), raw_key.end(), key.begin());
        std::copy(raw_nonce.begin(), raw_nonce.end(), nonce.begin());
        const auto plain = hex(v.GetNamedString(L"plain"));
        auto encrypted = hex(v.GetNamedString(L"jlu"));
        expect(decrypt(key, name, encrypted) == plain, L"Python → C++ decrypt failed");
        const auto sealed = encrypt(key, nonce, name, plain);
        expect(sealed == encrypted, L"Python/C++ byte mismatch");
        atomic_write(output / (name + ".enc"), encrypt(key, random_nonce(), name, plain));
        for (size_t size = 0; size < encrypted.size(); ++size) {
            bool rejected = false;
            try {
                decrypt(key, name, std::span(encrypted).first(size));
            } catch (const HostError& error) {
                rejected = std::wstring_view(error.code) == L"crypto";
            }
            expect(rejected, L"Truncated JLUT1 accepted");
        }
        for (size_t offset = 0; offset < encrypted.size(); ++offset) {
            encrypted[offset] ^= 1;
            bool rejected = false;
            try {
                decrypt(key, name, encrypted);
            } catch (const HostError& error) {
                rejected = std::wstring_view(error.code) == L"crypto";
            }
            expect(rejected, L"Modified JLUT1 accepted");
            encrypted[offset] ^= 1;
        }
        bool rejected = false;
        try {
            decrypt(key, "wrong-aad", sealed);
        } catch (const HostError& error) {
            rejected = std::wstring_view(error.code) == L"crypto";
        }
        expect(rejected, L"JLUT1 accepted wrong AAD");
    }
    std::cout << "JLUT1 Python vectors, truncation, tampering and AAD passed\n";
}

static void allowlist() {
    for (const auto host : {L"jlu.edu.cn", L"cas.jlu.edu.cn", L"deep.oa.jlu.edu.cn", L"API.GITHUB.COM", L"github.com",
                            L"jdyy.cn", L"www.jdyy.cn", L"jdey.com.cn", L"m.zrlyyy.com",
                            L"objects.githubusercontent.com", L"release-assets.githubusercontent.com"})
        expect(allowed_host(host), L"Allowed hostname rejected");
    for (const auto host : {L"127.0.0.1", L"jlu.edu.cn.example.org", L"badjdyy.cn",
                            L"api.github.com.example.org", L"[::1]", L"localhost", L"evilgithub.com"})
        expect(!allowed_host(host), L"Unlisted hostname accepted");
    std::cout << "Production host allowlist passed\n";
}

static JsonObject call(std::wstring_view base, std::wstring_view path, DWORD timeout = 3000,
                       const IJsonValue& headers = array({})) {
    return http_request(object({{L"url", str(std::wstring(base) + std::wstring(path))},
                                {L"method", str(L"GET")}, {L"timeoutMs", num(timeout)},
                                {L"headers", headers}}),
                        static_cast<uint16_t>(std::stoul(std::wstring(base.substr(base.rfind(L':') + 1)))),
                        SteadyClock::now());
}

static void http_test(std::wstring_view base) {
    const auto initial = call(base, L"/redirect");
    expect(initial.GetNamedNumber(L"status") == 302, L"WinHTTP followed a redirect");
    expect(initial.GetNamedString(L"url") == std::wstring(base) + L"/redirect", L"Response URL changed");
    const auto headers = initial.GetNamedArray(L"headers");
    std::vector<std::wstring> actual;
    std::vector<std::wstring> cookies;
    for (const auto& header : headers) {
        const auto pair = header.GetArray();
        if (pair.GetStringAt(0) == L"set-cookie") {
            cookies.emplace_back(pair.GetStringAt(1));
            actual.emplace_back(pair.GetStringAt(1));
        }
        if (pair.GetStringAt(0) == L"location")
            actual.emplace_back(pair.GetStringAt(1));
    }
    expect(cookies == std::vector<std::wstring>{L"a=1; Path=/", L"b=2; Path=/"},
           L"Duplicate Set-Cookie fields were reordered or merged");
    expect(actual.size() == 3 && std::ranges::find(actual, L"/target") != actual.end(),
           L"Location field missing or repeated");
    if (actual != std::vector<std::wstring>{L"a=1; Path=/", L"/target", L"b=2; Path=/"})
        std::cout << "WinHTTP reordered distinct response-header names; same-name values preserved\n";
    const auto second = call(base, L"/inspect");
    expect(text(unbase64(second.GetNamedString(L"body"))) == "none", L"WinHTTP stored a Cookie");
    const auto third = call(base, L"/inspect", 3000, array({array({str(L"Cookie"), str(L"explicit=1")})}));
    expect(text(unbase64(third.GetNamedString(L"body"))) == "explicit=1", L"Explicit Cookie was lost");
    const auto uncached = call(base, L"/inspect");
    expect(text(unbase64(uncached.GetNamedString(L"body"))) == "none", L"WinHTTP reused a cached response");
    bool timed_out = false;
    auto started = SteadyClock::now();
    try {
        call(base, L"/slow", 140);
    } catch (const HostError& error) {
        timed_out = std::wstring_view(error.code) == L"timeout";
    }
    expect(timed_out && SteadyClock::now() - started < std::chrono::seconds(1), L"HTTP overall timeout failed");
    std::cout << "WinHTTP redirect, duplicate header values in order, explicit Cookie, no cache and overall timeout passed\n";
}

int wmain(int argc, wchar_t** argv) {
    winrt::init_apartment();
    try {
        if (argc == 3 && std::wstring_view(argv[1]) == L"http") {
            http_test(argv[2]);
        } else if (argc == 4 && std::wstring_view(argv[1]) == L"credential") {
            const auto original = unbase64(argv[3]);
            const auto key = read_credential(argv[2]);
            expect(key && std::ranges::equal(*key, original), L"Python → C++ credential mismatch");
            auto reverse = *key;
            std::reverse(reverse.begin(), reverse.end());
            write_credential(argv[2], reverse);
            std::cout << "Native Credential Manager read and write passed\n";
        } else if (argc == 3 && std::wstring_view(argv[1]).starts_with(L"R7W-")) {
            test_r7_storage(argv[1], argv[2]);
        } else if (argc == 3 && std::wstring_view(argv[1]).starts_with(L"W9-")) {
            test_r9_tray(argv[1], argv[2]);
        } else {
            expect(argc == 3, L"Expected vector file and output directory");
            vectors(argv[1], argv[2]);
            allowlist();
            test_durable_write(argv[2]);
            std::cout << "R3W-10 durable flush order and failure passed\n";
            test_tray_state(argv[2]);
        }
        return 0;
    } catch (const HostError& error) {
        std::cerr << winrt::to_string(error.message) << '\n';
    } catch (const winrt::hresult_error& error) {
        std::cerr << winrt::to_string(error.message()) << '\n';
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
    }
    return 1;
}
