#pragma once
#include "common.h"

#include <array>

namespace atlas {
using Key = std::array<BYTE, 32>;
using Nonce = std::array<BYTE, 12>;
inline constexpr std::wstring_view app_service = L"SuperJLU.Atlas";
inline constexpr std::wstring_view legacy_service = L"jlu-toolkit";

std::optional<Key> read_credential(std::wstring_view service);
void write_credential(std::wstring_view service, const Key& key);
Nonce random_nonce();
Bytes encrypt(const Key& key, const Nonce& nonce, std::string_view name, std::span<const BYTE> plain);
Bytes decrypt(const Key& key, std::string_view name, std::span<const BYTE> encrypted);

class Storage {
public:
    Storage(fs::path root, fs::path legacy, std::wstring service,
            std::wstring legacy_key_service = std::wstring(legacy_service));
    IJsonValue get(std::wstring_view name, bool secret);
    void set(std::wstring_view name, const IJsonValue& value, bool secret);
    void remove(std::wstring_view name);
    JsonArray list() const;
    JsonArray list_legacy() const;
    IJsonValue read_legacy(std::wstring_view relative) const;
    bool core_changed() const;
    void forget_core_revision() { core_revision_.reset(); }

private:
    using Revision = std::array<uint64_t, 3>;
    static Revision revision(HANDLE file);
    winrt::file_handle open_core() const;
    fs::path root_;
    fs::path legacy_;
    std::wstring service_;
    std::wstring legacy_key_service_;
    std::optional<Key> key_;
    std::optional<Revision> core_revision_;
    const Key& master_key(bool create);
    fs::path record(std::wstring_view name, bool secret) const;
};
}  // namespace atlas
