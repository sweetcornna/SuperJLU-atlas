#pragma once
#include "common.h"

#include <array>
#include <functional>
#include <map>
#include <set>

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
inline constexpr uint64_t max_store_revision = (uint64_t{1} << 53) - 1;

struct StoreRecord {
    IJsonValue value = nil();
    uint64_t revision = 0;
    DWORD writer = 0;
    bool present = false;
};

struct StorageReset {
    uint64_t generation = 0;
    std::wstring reason;
    bool pending = false;
    bool complete = true;
};

struct StoreChange {
    std::set<std::wstring> names;
    std::optional<StorageReset> reset;
    bool tray = false;
};

class StoreChanges {
public:
    explicit StoreChanges(const fs::path& root);
    ~StoreChanges();
    HANDLE event() const { return signal_.get(); }
    StoreChange take(bool notified = true);
    bool pending() const { return scan_pending_; }

private:
    bool watch();
    StoreChange scan();
    using Stamp = std::pair<uint64_t, DWORD>;
    fs::path directory_;
    std::map<std::wstring, Stamp> known_;
    std::map<std::wstring, Stamp> known_tray_;
    uint64_t generation_ = 0;
    bool complete_ = true;
    bool watching_ = false;
    bool scan_pending_ = true;
    winrt::file_handle directory_handle_;
    winrt::handle signal_;
    OVERLAPPED change_{};
    alignas(DWORD) std::array<BYTE, 16384> notices_{};
};

class Storage {
public:
    Storage(fs::path root, fs::path legacy, std::wstring service,
            std::wstring legacy_key_service = std::wstring(legacy_service), bool read_only = false);
    IJsonValue get(std::wstring_view name, bool secret);
    void set(std::wstring_view name, const IJsonValue& value, bool secret);
    void remove(std::wstring_view name);
    StoreRecord get_versioned(std::wstring_view name, StorageReset* reset = nullptr) const;
    std::optional<uint64_t> compare_and_set(std::wstring_view name, uint64_t revision, const IJsonValue& value);
    JsonArray list(StorageReset* reset = nullptr) const;
    IJsonValue get_cache(std::wstring_view name) const;
    void set_cache(std::wstring_view name, const IJsonValue& value, uint64_t generation,
                   std::optional<uint64_t> basis = {});
    using CacheSave = std::function<void(const IJsonValue&)>;
    bool use_cache(std::wstring_view name, uint64_t generation,
                   const std::function<void(const IJsonValue&, const CacheSave&)>& action,
                   std::optional<uint64_t> basis = {});
    bool while_current(uint64_t generation, const std::function<void()>& action);
    // Called during a while_current/use_cache delivery, with the archive lock held.
    void remember_toast(uint64_t generation, std::wstring_view tag, std::wstring_view reminder = {});
    // Called from ReminderPlan::reconcile with the archive lock held.
    void revoke_reminder_toasts(uint64_t generation, const std::set<std::wstring>& active,
                                const std::function<void(std::wstring_view)>& remove);
    void revoke_toasts(const std::function<void(std::wstring_view)>& remove);
    void recover(std::wstring_view package_family = {});
    void clear_for_user(std::wstring_view package_family = {});
    void expire_quarantine();
    StorageReset reset_state() const;
    std::optional<std::wstring> pending_reset() const;
    JsonArray list_legacy() const;
    IJsonValue read_legacy(std::wstring_view relative) const;

private:
    fs::path root_;
    fs::path legacy_;
    std::wstring service_;
    std::wstring legacy_key_service_;
    bool read_only_;
    Key master_key() const;
    void check_basis(std::optional<uint64_t> basis, uint64_t floor, bool rebase) const;
    void write_cache(std::wstring_view name, const IJsonValue& value,
                     std::optional<uint64_t> basis) const;
    void begin_msix_migration(std::wstring_view family);
    void finish_recovery();
    StoreRecord read_record(std::wstring_view name, uint64_t floor, bool cache = false,
                            bool rebase = false) const;
    StoreRecord read_record(std::wstring_view name, const std::optional<Key>& key,
                            uint64_t floor = 0, bool cache = false, bool rebase = false) const;
    std::optional<uint64_t> commit(std::wstring_view name, std::optional<uint64_t> expected,
                                  const IJsonValue& value, bool present);
    fs::path record(std::wstring_view name, bool secret) const;
};

#ifdef ATLAS_STORAGE_TESTS
void set_storage_test_crypto_status(LONG status, unsigned count = 1);
void set_storage_test_directory_status(DWORD completion, DWORD rearm, bool zero_bytes = false);
void set_storage_test_credential_error(DWORD error);
void set_storage_test_interrupt(std::wstring_view step);
#endif
}  // namespace atlas
