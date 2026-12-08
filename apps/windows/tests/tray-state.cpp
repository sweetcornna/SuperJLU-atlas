#include "tray-state.h"

#include <winrt/Windows.Data.Xml.Dom.h>
#include <wincred.h>
#include <objbase.h>
#include <iostream>
#include <future>
#include <chrono>

using namespace atlas;

static void expect(bool condition, const wchar_t* message) {
    require(condition, L"test", message);
}

static void test_recovery(const fs::path& root, const std::wstring& service) {
    Storage gui(root, {}, service), cli(root, {}, service);
    gui.set(L"core_state", str(L"旧档案"), true);
    const auto old = gui.get_versioned(L"core_state").revision;
    const auto absent = gui.get_versioned(L"absent").revision;
    const auto path = root / L"store/v-core_state.enc";
    const auto original = read_file(path).value();
    set_storage_test_crypto_status(static_cast<LONG>(0xc0000017)); // STATUS_NO_MEMORY
    cli.recover();
    expect(read_file(path) == original && !cli.pending_reset(),
           L"R5W-3: a transient BCrypt failure quarantined intact data");
    set_storage_test_crypto_status(static_cast<LONG>(0xc0000017), 3);
    bool crypto_error = false;
    try {
        cli.recover();
    } catch (const HostError& error) {
        crypto_error = std::wstring_view(error.code) == L"crypto";
    }
    expect(crypto_error && read_file(path) == original && !fs::exists(root / L"storage-quarantine"),
           L"R5W-3: repeated provider failure did not preserve the archive");

    StoreChanges changes(root);
    auto damaged = original;
    damaged.back() ^= 1;
    atomic_write(path, damaged);
    cli.recover();
    expect(cli.pending_reset() == L"corrupt" && !fs::exists(path), L"R5W-4: recovery did not complete");
    expect(!gui.compare_and_set(L"absent", absent, str(L"旧空档案")),
           L"R5W-1: an absent key reused its pre-reset CAS revision");
    const auto empty = cli.get_versioned(L"core_state");
    expect(cli.compare_and_set(L"core_state", empty.revision, str(L"新档案")).has_value() &&
           !gui.compare_and_set(L"core_state", old, str(L"旧档案")),
           L"R5W-1: the old CAS revision could overwrite the new archive");
    expect(WaitForSingleObject(changes.event(), 5000) == WAIT_OBJECT_0, L"R5W-6: missing recovery event");
    set_storage_test_directory_status(ERROR_SUCCESS, ERROR_SUCCESS, true);
    expect(changes.take().reset.has_value(),
           L"R5W-6: completed reset did not reach the watcher");

    // Simulate a crash after moving the last active record and before replacing a missing key.
    const auto quarantined = root / L"storage-quarantine/2/store/v-core_state.enc";
    fs::create_directories(quarantined.parent_path().parent_path());
    fs::rename(path.parent_path(), quarantined.parent_path());
    check_win(CredDeleteW(service.c_str(), CRED_TYPE_GENERIC, 0), L"test", L"remove synthetic key");
    atomic_write(root / L"storage-generation.json",
                 R"({"generation":2,"phase":"isolate","reason":"key-missing","pending":true})");
    expect(WaitForSingleObject(changes.event(), 5000) == WAIT_OBJECT_0, L"R6W-5: missing isolation notification");
    set_storage_test_directory_status(ERROR_SUCCESS, ERROR_SUCCESS, true);
    expect(changes.take().reset.has_value() && gui.reset_state().generation == 2,
           L"R6W-5: interrupted isolation did not invalidate the resident archive");
    cli.recover();
    expect(cli.pending_reset() == L"key-missing" && read_credential(service).has_value() &&
           fs::exists(quarantined), L"R5W-4: startup did not finish the interrupted isolation");
    expect(WaitForSingleObject(changes.event(), 5000) == WAIT_OBJECT_0, L"R6W-5: missing recovery notification");
    set_storage_test_directory_status(ERROR_SUCCESS, ERROR_SUCCESS, true);
    expect(changes.take().reset.has_value(), L"R6W-5: completed isolation did not renew the tray");
    const auto key = read_credential(service);
    cli.set(L"core_state", object({{L"storageReset", object({{L"reason", str(L"key-missing")}})}}), true);
    expect(!gui.pending_reset() && gui.reset_state().generation == 2 && gui.reset_state().reason == L"key-missing",
           L"S4: core confirmation removed the generation needed by another process");
    const auto old_batch = root / L"storage-quarantine/expired";
    fs::create_directory(old_batch);
    fs::last_write_time(old_batch, fs::file_time_type::clock::now() - std::chrono::hours(31 * 24));
    cli.expire_quarantine();
    expect(!fs::exists(old_batch) && fs::exists(quarantined), L"S5: quarantine retention is incorrect");
    cli.set(L"core_state", object({{L"credentialRevisions", object({{L"test", str(L"forgotten")}})}}), true);
    expect(!fs::exists(root / L"storage-quarantine") && read_credential(service) == key,
           L"S2/S5: forgetting an account left archives behind or changed the key");

    cli.set(L"gone", str(L"记录"), true);
    StoreChanges overflow(root);
    fs::remove(root / L"store/v-gone.enc");
    expect(WaitForSingleObject(overflow.event(), 5000) == WAIT_OBJECT_0, L"R5W-5: missing directory event");
    set_storage_test_directory_status(ERROR_NOTIFY_ENUM_DIR, ERROR_NOTIFY_ENUM_DIR);
    const auto removed = overflow.take();
    expect(removed.names.contains(L"gone"), L"R5W-5: overflow lost a deleted record");
    overflow.take(); // Rearm after the injected registration error.
    cli.set(L"new", str(L"记录"), true);
    expect(WaitForSingleObject(overflow.event(), 5000) == WAIT_OBJECT_0, L"R5W-5: watcher did not rearm");
    set_storage_test_directory_status(ERROR_SUCCESS, ERROR_SUCCESS, true);
    expect(overflow.take().names.empty(), L"R5W-5: own write was reported as external");
    fs::remove(root / L"store/v-new.enc");
    expect(WaitForSingleObject(overflow.event(), 5000) == WAIT_OBJECT_0, L"R5W-5: missing event before zero-byte completion");
    set_storage_test_directory_status(ERROR_SUCCESS, ERROR_SUCCESS, true);
    expect(overflow.take().names.contains(L"new"), L"R5W-5: zero-byte completion lost a deleted key");
    cli.set(L"new", str(L"记录"), true);

    winrt::file_handle file(CreateFileW((root / L"storage.lock").c_str(), GENERIC_READ | GENERIC_WRITE,
        FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr));
    OVERLAPPED region{};
    check_win(LockFileEx(file.get(), LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &region),
              L"test", L"R5W-2: lock the storage file from another handle");
    std::promise<void> running;
    auto read = std::async(std::launch::async, [&] {
        winrt::init_apartment();
        running.set_value();
        return gui.get_versioned(L"new").revision;
    });
    running.get_future().wait();
    const auto blocked = read.wait_for(std::chrono::milliseconds(100)) == std::future_status::timeout;
    check_win(UnlockFileEx(file.get(), 0, 1, 0, &region), L"test", L"unlock storage fixture");
    expect(read.get() > 0 && blocked, L"R5W-2: storage read ignored the shared file lock");
    const auto forgotten_generation = cli.reset_state().generation;
    cli.set_cache(L"snapshot", object({}), forgotten_generation);
    const auto partial = root / L"storage-quarantine" / std::to_wstring(forgotten_generation + 1);
    fs::create_directories(partial);
    fs::rename(root / L"store", partial / L"store");
    atomic_write(root / L"storage-generation.json", utf8(object({
        {L"generation", num(static_cast<double>(forgotten_generation + 1))}, {L"phase", str(L"isolate")},
        {L"reason", str(L"corrupt")}, {L"pending", atlas::boolean(true)}})));
    cli.recover();
    expect(fs::exists(partial / L"tray/store/v-snapshot.enc") && !fs::exists(root / L"tray/store"),
           L"R5W-4: interrupted recovery skipped the remaining tray cache");

    cli.set(L"core_state", str(L"新档案"), true);
    const auto before_clear = gui.get_versioned(L"core_state").revision;
    cli.clear_for_user();
    expect(gui.get_versioned(L"core_state").value.ValueType() == JsonValueType::Null &&
           !gui.compare_and_set(L"core_state", before_clear, str(L"旧存档")) &&
           !fs::exists(root / L"storage-quarantine") && read_credential(service) == key,
           L"S2/S3/S5: explicit reset kept data or lost the key");
    const auto empty_clear = gui.get_versioned(L"never-written").revision;
    fs::create_directories(root / L"storage-quarantine/leftover");
    cli.set_cache(L"reminders", str(L"旧提醒"), cli.reset_state().generation);
    cli.clear_for_user();
    expect(gui.get_versioned(L"never-written").revision > empty_clear &&
           !gui.compare_and_set(L"never-written", empty_clear, str(L"旧存档")) &&
           !fs::exists(root / L"storage-quarantine") && !fs::exists(root / L"tray/store") &&
           !gui.pending_reset() && read_credential(service) == key,
           L"R6W-4: clearing an empty archive left a stale revision or native cache");
    std::cout << "R5W-1/2/3/4/5/6 stale CAS, storage lock, crypto retry, interrupted isolation and directory rescan passed\n";
}

static void test_msix_upgrade(const fs::path& account, const std::wstring& service) {
    constexpr auto family = L"SuperJLU.Atlas_fixture";
    const auto shared = account / L"SuperJLU/Atlas";
    const auto private_root = account / L"Packages" / family / L"LocalCache/Local/SuperJLU/Atlas";
    const auto record = fs::path(L"store/v-core_state.enc");
    Storage old_app(private_root, {}, service), new_app(shared, {}, service);
    old_app.clear_for_user();
    old_app.set(L"core_state", str(L"旧 MSIX 离线订阅"), true);
    old_app.set(L"theme", str(L"dark"), false);
    old_app.set_cache(L"snapshot", str(L"预发布缓存"), old_app.reset_state().generation);
    const auto previous = old_app.get_versioned(L"core_state");
    const auto original = read_file(private_root / record).value();
    auto corrupted = original;
    corrupted.back() ^= 1;
    atomic_write(private_root / record, corrupted);
    bool refused = false;
    try {
        new_app.recover(family);
    } catch (const HostError& error) {
        refused = std::wstring_view(error.code) == L"crypto";
    }
    expect(refused && read_file(private_root / record) == corrupted && !fs::exists(shared / record),
           L"R6W-6: failed authentication published or changed the private archive");
    atomic_write(private_root / record, original);
    new_app.recover(family);
    Storage portable(shared, {}, service);
    const auto imported = portable.get_versioned(L"core_state");
    expect(imported.revision == previous.revision && imported.value.GetString() == previous.value.GetString() &&
           portable.get(L"theme", false).GetString() == L"dark" &&
           portable.get_cache(L"snapshot").GetString() == L"预发布缓存" && !fs::exists(private_root / record),
           L"R6W-6: portable archive did not inherit the verified private data");
    old_app.set(L"core_state", str(L"旧位置的迟到写入"), true);
    new_app.recover(family);
    expect(portable.get_versioned(L"core_state").value.GetString() == previous.value.GetString(),
           L"R6W-6: private data replaced the shared archive");
    std::cout << "R6W-6 verified private MSIX archive is readable from the shared portable profile\n";
}

static void interrupt_at(std::wstring_view step, const std::function<void()>& operation) {
    set_storage_test_interrupt(step);
    try {
        operation();
    } catch (const HostError& error) {
        if (std::wstring_view(error.code) == L"test") return;
        throw;
    }
    fail(L"test", L"没有进入清理中断点 " + std::wstring(step));
}

static void test_intent_replay(const fs::path& account, const std::wstring& service) {
    constexpr auto family = L"Atlas_Fixture";
    constexpr auto archive = L"store/v-core_state.enc";
    constexpr auto cache = L"tray/store";
    constexpr auto quarantine = L"storage-quarantine/fixture";
    constexpr auto tag = L"{915B6DA8-C575-4303-B658-B641CB1542E0}";
    unsigned fixture = 0;
    for (const auto step : {L"clear-intent", L"clear-store", L"clear-staged", L"clear-notice",
                            L"clear-cache", L"clear-quarantine", L"clear-private-store",
                            L"clear-private-staged", L"clear-private-notice", L"clear-private-cache",
                            L"clear-private-quarantine", L"msix-migrate", L"msix-store",
                            L"msix-cache", L"msix-quarantine"}) {
        const auto base = account / std::to_wstring(++fixture);
        const auto shared = base / L"SuperJLU/Atlas";
        const auto source = base / L"Packages" / family / L"LocalCache/Local/SuperJLU/Atlas";
        Storage old_msix(source, {}, service), gui(shared, {}, service);
        old_msix.clear_for_user();
        const auto generation = old_msix.reset_state().generation;
        const auto populate = [&] {
            old_msix.set(L"core_state", str(L"private"), true);
            old_msix.set_cache(L"snapshot", str(L"cache"), generation);
            fs::create_directories(source / quarantine);
        };
        populate();
        const auto original = old_msix.get_versioned(L"core_state").revision;
        const auto migration = std::wstring_view(step).starts_with(L"msix-");
        interrupt_at(migration ? step : L"msix-migrate", [&] { gui.recover(family); });
        Storage restarted(shared, {}, service);
        restarted.recover();
        expect(restarted.get_versioned(L"core_state").revision == original &&
               restarted.get_cache(L"snapshot").GetString() == L"cache" &&
               fs::exists(shared / quarantine) && !fs::exists(source / archive),
               L"S10: interrupted MSIX migration lost data");
        if (migration) continue;

        expect(restarted.while_current(generation, [&] { restarted.remember_toast(generation, tag); }),
               L"S11: failed to persist synthetic toast ID");
        populate();
        atomic_write(shared / L"storage-generation.json", "{truncated");
        interrupt_at(step, [&] { restarted.clear_for_user(); });
        StoreChanges resident(shared);
        set_storage_test_credential_error(ERROR_NO_SUCH_LOGON_SESSION);
        Storage after_clear(shared, {}, service);
        after_clear.recover();
        const auto reset = after_clear.reset_state();
        expect(reset.generation == generation + 1 && reset.complete &&
               after_clear.get_versioned(L"core_state").revision > original && after_clear.list().Size() == 0 &&
               !fs::exists(shared / archive) && !fs::exists(shared / cache) && !fs::exists(shared / quarantine) &&
               !fs::exists(source / archive) && !fs::exists(source / cache) && !fs::exists(source / quarantine) &&
               fs::exists(shared / L"storage-generation.invalid"),
               L"S9/S10: clear replay lost a deletion or reused a generation");
        expect(WaitForSingleObject(resident.event(), 5000) == WAIT_OBJECT_0 &&
               resident.take().names.contains(L"core_state"), L"S11: clear replay did not notify the resident");
        set_storage_test_credential_error(ERROR_SUCCESS);
        std::vector<std::wstring> revoked;
        const auto revoke = [&](std::wstring_view tag) { revoked.emplace_back(tag); };
        interrupt_at(L"revoke-toast", [&] { after_clear.revoke_toasts(revoke); });
        after_clear.revoke_toasts(revoke);
        expect(revoked == std::vector<std::wstring>{tag, tag}, L"S11: toast ID was lost during clear replay");
    }
    for (const auto step : {L"isolate-store", L"isolate-cache", L"forget-commit", L"clear-cache", L"clear-quarantine"}) {
        const auto root = account / L"archive" / step;
        Storage gui(root, {}, service);
        gui.set(L"core_state", str(L"old"), true);
        gui.set(L"other", str(L"preserved on forget"), true);
        gui.set_cache(L"snapshot", str(L"cache"), 0);
        fs::create_directories(root / quarantine);
        const bool isolation = std::wstring_view(step).starts_with(L"isolate-");
        if (isolation) {
            auto damaged = read_file(root / archive).value();
            damaged.back() ^= 1;
            atomic_write(root / archive, damaged);
            interrupt_at(step, [&] { gui.recover(); });
        } else {
            const auto forget = object({{L"credentialRevisions", object({{L"account", str(L"forgotten")}})}});
            interrupt_at(step, [&] { gui.set(L"core_state", forget, true); });
        }
        Storage restarted(root, {}, service);
        restarted.recover();
        expect(restarted.reset_state().generation == 1 && restarted.reset_state().complete &&
               !fs::exists(root / cache), L"S10: isolation or forgetting did not resume");
        if (isolation) {
            expect(restarted.pending_reset() == L"corrupt" &&
                   fs::exists(root / L"storage-quarantine/1/tray/store/v-snapshot.enc"),
                   L"S10: isolation lost data or its pending notice");
        } else {
            expect(restarted.get_versioned(L"core_state").value.GetObject().HasKey(L"credentialRevisions") &&
                   restarted.get_versioned(L"other").value.GetString() == L"preserved on forget" &&
                   !fs::exists(root / quarantine), L"S10: forgetting lost unrelated data");
        }
    }
    std::cout << "S9–S11 replayed interrupted clear, MSIX migration, isolation, account forgetting and toast revocation\n";
}

void test_r7_storage(std::wstring_view bug, const fs::path& directory) {
    GUID id{};
    winrt::check_hresult(CoCreateGuid(&id));
    wchar_t guid[40]{};
    StringFromGUID2(id, guid, static_cast<int>(std::size(guid)));
    const auto service = std::wstring(L"SuperJLU.Atlas.Test.") + guid;
    const auto remove_key = [](const wchar_t* name) { CredDeleteW(name, CRED_TYPE_GENERIC, 0); };
    const std::unique_ptr<const wchar_t, decltype(remove_key)> credential(service.c_str(), remove_key);
    write_credential(service, Key{});
    const auto account = directory / guid;
    if (bug == L"R7W-S10") {
        test_intent_replay(account, service);
        const auto root = account / L"water";
        const auto watermark = root / L"storage-generation.watermark";
        Storage profile(root, {}, service);
        profile.clear_for_user();
        const auto raw = read_file(watermark).value();
        for (size_t offset = 0; offset < raw.size(); ++offset) {
            const auto previous = profile.reset_state().generation;
            auto damaged = raw;
            damaged[offset] ^= 0x01;
            atomic_write(watermark, damaged);
            profile.clear_for_user();
            expect(profile.reset_state().generation == previous + 1,
                   L"S9: one-bit watermark corruption allocated the wrong generation");
        }
        return;
    }
    constexpr auto family = L"SuperJLU.Atlas_R7Fixture";
    const auto shared = account / L"SuperJLU/Atlas";
    const auto source = account / L"Packages" / family / L"LocalCache/Local/SuperJLU/Atlas";
    Storage gui(shared, {}, service), old_msix(source, {}, service);
    constexpr auto record = L"store/v-core_state.enc";
    constexpr auto snapshot = L"tray/store/v-snapshot.enc";
    constexpr auto quarantine = L"storage-quarantine/1";
    if (bug == L"R7W-3") {
        gui.set(L"core_state", str(L"档案"), true);
        set_storage_test_credential_error(ERROR_NO_SUCH_LOGON_SESSION);
        gui.clear_for_user();
        Storage restarted(shared, {}, service);
        restarted.recover();
        expect(restarted.reset_state().complete && !fs::exists(shared / record),
               L"R7W-3: clear did not finish with Credential Manager offline");
        set_storage_test_credential_error(ERROR_SUCCESS);
        expect(read_credential(service).has_value(), L"R7W-3: clear touched the wrapper key");
        return;
    }
    old_msix.set(L"core_state", str(L"旧 MSIX 档案"), true);
    old_msix.set_cache(L"snapshot", str(L"旧缓存"), 0);
    fs::create_directories(source / quarantine);
    if (bug == L"R7W-4") {
        set_storage_test_interrupt(L"msix-migrate");
        bool interrupted = false;
        try {
            gui.recover(family);
        } catch (const HostError& error) {
            interrupted = std::wstring_view(error.code) == L"test";
        }
        expect(interrupted && fs::exists(source / record), L"R7W-4: migration did not reach its intent");
        Storage portable(shared, {}, service);
        portable.clear_for_user();
        expect(!fs::exists(source / record) && !fs::exists(source / snapshot) && !fs::exists(source / quarantine),
               L"R7W-4: clear missed the private migration source");
        return;
    }
    const auto temp = shared / (std::wstring(record) + L"{915B6DA8-C575-4303-B658-B641CB1542E0}");
    winrt::file_handle held;
    if (bug == L"R7W-1") {
        atomic_write(temp, "partial");
        held.attach(CreateFileW(temp.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                                FILE_ATTRIBUTE_NORMAL, nullptr));
        expect(static_cast<bool>(held), L"R7W-1: could not lock the leftover temporary file");
    } else {
        auto damaged = read_file(source / snapshot).value();
        damaged.back() ^= 1;
        atomic_write(source / snapshot, damaged);
    }
    gui.recover(family);
    Storage portable(shared, {}, service);
    portable.recover();
    expect(portable.get_versioned(L"core_state").value.GetString() == L"旧 MSIX 档案" &&
           !fs::exists(source / record), L"R7W-1/R7W-5: private archive was unavailable to the portable CLI");
    if (bug == L"R7W-1") {
        expect(fs::exists(temp), L"S12: test did not keep the temporary file locked through migration");
        held.close();
        portable.expire_quarantine();
        expect(!fs::exists(temp), L"S12: maintenance did not retry the temporary file");
    }
    if (bug == L"R7W-5") {
        expect(!restore_tray_record(portable, L"snapshot", [](const auto&) {}),
               L"R7W-5: damaged cache appeared usable");
        portable.set_cache(L"snapshot", str(L"重建缓存"), 0);
        expect(portable.get_cache(L"snapshot").GetString() == L"重建缓存", L"R7W-5: cache did not rebuild");
    }
}

void test_r9_tray(std::wstring_view bug, const fs::path& dir) {
    GUID id{};
    winrt::check_hresult(CoCreateGuid(&id));
    wchar_t guid[40]{};
    StringFromGUID2(id, guid, static_cast<int>(std::size(guid)));
    const auto fixture = std::wstring(L"SuperJLU.Atlas.Test.Tray.") + guid;
    if (bug == L"W9-3") {
        const auto subkey = L"Software\\" + fixture;
        const auto cleanup = [](const wchar_t* name) { RegDeleteTreeW(HKEY_CURRENT_USER, name); };
        const std::unique_ptr<const wchar_t, decltype(cleanup)> registry(subkey.c_str(), cleanup);
        HKEY root{}, run{};
        winrt::check_hresult(HRESULT_FROM_WIN32(RegCreateKeyExW(HKEY_CURRENT_USER, subkey.c_str(),
            0, nullptr, 0, KEY_ALL_ACCESS, nullptr, &root, nullptr)));
        const std::unique_ptr<std::remove_pointer_t<HKEY>, decltype(&RegCloseKey)> close(root, RegCloseKey);
        winrt::check_hresult(HRESULT_FROM_WIN32(RegCreateKeyExW(root,
            L"Software\\Microsoft\\Windows\\CurrentVersion\\Run", 0, nullptr, 0, KEY_ALL_ACCESS,
            nullptr, &run, nullptr)));
        RegCloseKey(run);
        constexpr auto original = L"\"D:\\Old folder\\SuperJLU.exe\" --tray";
        constexpr auto moved = L"\"D:\\New folder\\SuperJLU.exe\" --tray";
        toggle_portable_startup(original, root);
        expect(portable_startup_enabled(original, root), L"W9-3: initial startup registration was missing");
        expect(!portable_startup_enabled(moved, root), L"W9-3: moving the portable executable kept startup checked");
        toggle_portable_startup(moved, root);
        expect(portable_startup_enabled(moved, root) && !portable_startup_enabled(original, root),
               L"W9-3: one click did not update the startup path");
        expect(portable_startup_enabled(L"\"d:\\NEW FOLDER\\superjlu.EXE\" --tray", root),
               L"W9-3: Windows path casing changed the startup status");
        toggle_portable_startup(moved, root);
        expect(!portable_startup_enabled(moved, root), L"W9-3: startup stayed enabled after turning it off");
        std::cout << "W9-3 portable startup unchecked after move and re-registered by one click\n";
        return;
    }

    const auto cleanup = [](const wchar_t* name) { CredDeleteW(name, CRED_TYPE_GENERIC, 0); };
    const std::unique_ptr<const wchar_t, decltype(cleanup)> credential(fixture.c_str(), cleanup);
    Storage cache(dir / guid, {}, fixture);
    const auto reminder = [](std::wstring_view id, std::wstring_view due, std::wstring_view expiry) {
        return object({{L"id", str(id)}, {L"title", str(L"课程")}, {L"body", str(L"教室")},
                       {L"at", str(due)}, {L"expiresAt", str(expiry)}});
    };
    const auto before_sleep = notification_time(L"2026-12-08T07:40");
    const auto wake = notification_time(L"2026-12-08T08:42");
    const auto first = reminder(L"class-first", L"2026-12-08T07:45", L"2026-12-08T08:45");
    const auto second = reminder(L"class-second", L"2026-12-08T08:40", L"2026-12-08T09:40");
    const auto cancelled = reminder(L"class-cancelled", L"2026-12-08T08:41", L"2026-12-08T09:45");
    const auto unregistered = reminder(L"class-new-past", L"2026-12-08T08:42", L"2026-12-08T09:30");
    const auto new_future = reminder(L"class-new-future", L"2026-12-08T09:00", L"2026-12-08T10:00");
    ReminderPlan sleeping(cache);
    sleeping.replace(array({first, second, cancelled}), {}, before_sleep);
    BalloonSlot balloon;
    std::vector<std::wstring> shown;
    const auto send = [&](const auto& item) {
        const auto id = item.GetNamedString(L"id");
        if (!balloon.submitted(L"superjlu://tab/schedule", id)) return false;
        shown.emplace_back(id);
        return true;
    };
    sleeping.deliver(wake, send);
    expect(shown == std::vector<std::wstring>{L"class-first"}, L"W9-1: wake did not leave the second balloon waiting");
    balloon.shown();

    // The republishing host has not restored its own in-memory plan yet.
    ReminderPlan republish(cache);
    republish.replace(array({first, second, unregistered, new_future}), {}, wake);
    const auto persisted = cache.get_cache(L"reminders").GetObject().GetNamedArray(L"pending");
    expect(persisted.Size() == 2 && persisted.GetObjectAt(0).GetNamedString(L"id") == L"class-second" &&
           persisted.GetObjectAt(1).GetNamedString(L"id") == L"class-new-future",
           L"W9-1: wake republish must keep only the waiting class and the new future class");
    republish.reconcile([&](const auto& active) {
        expect(active.contains(balloon.reminder()), L"W9-1: wake republish stopped retaining the already-shown balloon");
    });
    balloon.closed();
    sleeping.deliver(wake + 1, send);
    expect(shown == std::vector<std::wstring>{L"class-first", L"class-second"},
           L"W9-1: the second reminder did not follow the first balloon");
    republish.replace(array({first, second, unregistered, new_future}), {}, wake + 2);
    balloon.closed();
    sleeping.deliver(wake + 2, send);
    expect(shown.size() == 2, L"W9-1: republishing duplicated a shown or newly introduced reminder");
    std::cout << "W9-1 S16 wake republish retained the second balloon without duplicating the first or registering a past class\n";
}

void test_tray_state(const fs::path& dir) {
    GUID id{};
    winrt::check_hresult(CoCreateGuid(&id));
    wchar_t guid[40]{};
    StringFromGUID2(id, guid, static_cast<int>(std::size(guid)));
    const auto service = std::wstring(L"SuperJLU.Atlas.Test.Tray.") + guid;
    const auto cleanup = [&](const wchar_t* name) { CredDeleteW(name, CRED_TYPE_GENERIC, 0); };
    const std::unique_ptr<const wchar_t, decltype(cleanup)> credential(service.c_str(), cleanup);
    Storage cache(dir / L"tray-test", {}, service);
    Storage gui(dir / L"shared-revisions", {}, service);
    Storage cli(dir / L"shared-revisions", {}, service);
    const auto old_path = dir / L"shared-revisions/store/v-core_state.enc";
    const auto old = utf8(str(L"旧版存档"));
    Key key{};
    write_credential(service, key);
    test_msix_upgrade(dir / L"msix-upgrade", service);
    atomic_write(old_path, encrypt(key, random_nonce(), "core_state",
        {reinterpret_cast<const BYTE*>(old.data()), old.size()}));
    const auto old_record = gui.get_versioned(L"core_state");
    expect(old_record.revision == 1 && old_record.value.GetString() == L"旧版存档", L"old JLUT1 record was lost");
    expect(cli.compare_and_set(L"core_state", old_record.revision, str(L"离线订阅")) == 2,
           L"first CAS on old-format record failed");
    expect(!gui.compare_and_set(L"core_state", old_record.revision, str(L"旧存档")),
           L"stale CAS overwrote another writer");
    gui.remove(L"core_state");
    const auto tombstone = Storage(dir / L"shared-revisions", {}, service).get_versioned(L"core_state");
    expect(tombstone.revision == 3 && !tombstone.present && tombstone.value.ValueType() == JsonValueType::Null,
           L"deletion revision was lost across reopen");
    const auto encoded = read_file(old_path).value();
    for (size_t offset = 0; offset < 17; ++offset) {
        auto changed = encoded;
        changed[offset] ^= 1;
        atomic_write(old_path, changed);
        bool rejected = false;
        try {
            cli.get_versioned(L"core_state");
        } catch (const HostError& error) {
            rejected = std::wstring_view(error.code) == L"crypto";
        }
        expect(rejected, L"modified version header accepted");
    }
    atomic_write(old_path, encoded);
    std::cout << "store-cas legacy JLUT1 and persistent tombstone revisions passed\n";

    auto snapshot = object({{L"v", num(2)}, {L"timezone", str(L"Asia/Shanghai")},
        {L"generatedAt", str(L"2026-01-05T12:30:00")},
        {L"termBoundary", str(L"2026-01-12")}});
    const auto due = notification_time(L"2026-01-05T13:00:00");
    const auto plan = array({object({{L"id", str(L"class-1")}, {L"title", str(L"课程")},
        {L"body", str(L"教室")}, {L"at", str(L"2026-01-05T13:00:00")}})});

    const auto basis = gui.get_versioned(L"core_state").revision;
    gui.set_cache(L"snapshot", snapshot, 0, basis);
    gui.set(L"core_state", str(L"仅改变档案"), true);
    expect(gui.get_cache(L"snapshot").GetObject().GetNamedNumber(L"basis") == static_cast<double>(basis),
           L"S8: unrelated writes invalidated a published snapshot");
    bool stale = false;
    try {
        gui.set_cache(L"snapshot", object({}), 0, basis);
    } catch (const HostError& error) {
        stale = std::wstring_view(error.code) == L"conflict";
    }
    expect(stale && gui.get_cache(L"snapshot").GetObject().GetNamedNumber(L"v") == 2,
           L"S8: stale basis overwrote the snapshot");

    cache.set_cache(L"snapshot", snapshot, 0);
    cache.set_cache(L"reminders", plan, 0);
    const auto snapshot_file = dir / L"tray-test/tray/store/v-snapshot.enc";
    auto corrupt = read_file(snapshot_file).value();
    corrupt.back() ^= 1;
    atomic_write(snapshot_file, corrupt);
    for (int run = 0; run < 2; ++run) {
        expect(restore_tray_record(cache, L"snapshot", [](const auto&) { return; }) == false,
               L"R3W-2: corrupt snapshot restored");
        expect(restore_tray_record(cache, L"reminders", [&](const auto& value) {
            expect(value.GetArray().Size() == 1, L"R3W-2: good reminders lost");
        }), L"R3W-2: good reminders not restored");
    }
    expect(read_file(snapshot_file) == corrupt, L"R3W-2: corrupt evidence changed");
    cache.set_cache(L"snapshot", snapshot, 0);
    const auto reminders_file = dir / L"tray-test/tray/store/v-reminders.enc";
    auto corrupt_reminders = read_file(reminders_file).value();
    corrupt_reminders.back() ^= 1;
    atomic_write(reminders_file, corrupt_reminders);
    expect(!restore_tray_record(cache, L"reminders", [](const auto&) {}),
           L"R3W-2: corrupt reminders restored");
    expect(restore_tray_record(cache, L"snapshot", [&](const auto& value) {
        expect(value.GetObject().GetNamedNumber(L"v") == 2, L"R3W-2: good snapshot lost");
    }), L"R3W-2: good snapshot not restored");
    cache.set_cache(L"reminders", plan, 0);
    std::cout << "R3W-2 corrupt tray cache recovery is independent and read only\n";

    StoreChanges tray_changes(dir / L"tray-test");
    const auto timestamp = fs::last_write_time(reminders_file);
    cache.set_cache(L"reminders", JsonArray(), 0);
    fs::last_write_time(reminders_file, timestamp);
    expect(WaitForSingleObject(tray_changes.event(), 5000) == WAIT_OBJECT_0 && tray_changes.take().tray,
           L"S8: replacement with the same timestamp did not wake the reminder scheduler");
    cache.set_cache(L"reminders", plan, 0);

    expect(tray_refresh_time(snapshot) == notification_time(L"2026-01-12T00:00"),
           L"R3W-4: did not schedule school term boundary");
    snapshot.Insert(L"generatedAt", str(L"2026-01-12T00:01:00"));
    expect(tray_refresh_time(snapshot) == notification_time(L"2026-01-26T00:00"),
           L"R3W-4: past term boundary prevented fourteen-day renewal");
    snapshot.Insert(L"coveredThrough", str(L"2026-02-01"));
    snapshot.Insert(L"termStart", str(L"2026-01-05"));
    snapshot.Insert(L"sessions", JsonArray());
    expect(tray_refresh_time(snapshot) == notification_time(L"2026-02-02T00:00"),
           L"coveredThrough should be inclusive in Shanghai");
    expect(!tray_needs_update(L"2026-02-01", L"2026-02-01T23:59:59") &&
           tray_needs_update(L"2026-02-01", L"2026-02-02T00:00:00"),
           L"coveredThrough display changed at the wrong time");
    std::cout << "R3W-4 term boundary and Shanghai coverage expiry notifications\n";
    expect(tray_needs_update(L"", L"2026-02-02T00:00:00"),
           L"R5W-7: null or missing coverage was shown as a known empty day");
    expect(!tray_needs_update(L"2026-02-01", L"2026-03-02T08:00:00", true) &&
           !tray_needs_update(L"", L"2026-03-02T08:00:00", true),
           L"S6: a known class after the holiday still prompted the user to update");
    std::cout << "S6 known classes beyond continuous coverage take priority over the update prompt\n";
    expect(headless_profile(L"profile", 9, L"WinSta0", L"Default") !=
           headless_profile(L"profile", 10, L"WinSta0", L"Default") &&
           headless_profile(L"profile", 9, L"WinSta0", L"Default") !=
           headless_profile(L"profile", 9, L"WinSta0", L"Other"),
           L"R5W-9: headless WebView2 profile was shared between desktops");

    ReminderPlan reminders(cache);
    reminders.restore(plan);
    reminders.deliver(due, [](const auto&) { return false; });
    expect(reminders.next(due) > due, L"R3W-5: failed delivery lost or immediately repeated");
    ReminderPlan restarted(cache);
    restarted.restore(cache.get_cache(L"reminders"));
    int delivered = 0;
    const auto deliver = [&](const auto&) { ++delivered; return true; };
    restarted.deliver(due + 1, deliver);
    expect(delivered == 1, L"R3W-5: no delivery after restart");
    ReminderPlan rollback(cache);
    rollback.restore(cache.get_cache(L"reminders"));
    rollback.replace(plan, {}, due - 1);
    rollback.deliver(due - 1, deliver);
    rollback.deliver(due, deliver);
    expect(delivered == 1, L"R3W-5: clock rollback repeated a delivered ID");
    const auto new_plan = array({object({{L"id", str(L"class-2")}, {L"title", str(L"新计划")},
        {L"body", str(L"教室")}, {L"at", str(L"2026-01-05T13:00:00")}})});
    reminders.replace(new_plan, {}, due - 1);
    rollback.replace(JsonArray(), {}, due - 1);
    reminders.deliver(due, [&](const auto&) { ++delivered; return true; });
    expect(delivered == 1, L"S8: replaced reminders were delivered from stale memory");
    std::cout << "R3W-5 unavailable delivery, restart, and clock rollback\n";

    const auto wake_plan = array({
        object({{L"id", str(L"still-in-class")}, {L"title", str(L"仍在上课")},
            {L"body", str(L"教室")}, {L"at", str(L"2026-01-05T12:00")},
            {L"expiresAt", str(L"2026-01-05T13:45")}}),
        object({{L"id", str(L"class-ended")}, {L"title", str(L"已下课")},
            {L"body", str(L"教室")}, {L"at", str(L"2026-01-05T12:59")},
            {L"expiresAt", str(L"2026-01-05T04:59:59Z")}}),
        object({{L"id", str(L"at-end")}, {L"title", str(L"正好下课")},
            {L"body", str(L"教室")}, {L"at", str(L"2026-01-05T12:59")},
            {L"expiresAt", str(L"2026-01-05T13:00")}}),
        object({{L"id", str(L"no-expiry")}, {L"title", str(L"无截止时间")},
            {L"body", str(L"教室")}, {L"at", str(L"2026-01-05T12:50")}}),
    });
    reminders.replace(wake_plan, {}, notification_time(L"2026-01-05T11:00"));
    ReminderPlan resumed(cache);
    std::vector<std::wstring> shown;
    resumed.deliver(due, [&](const auto& item) {
        shown.emplace_back(item.GetNamedString(L"id"));
        return true;
    });
    expect(shown == std::vector<std::wstring>{L"still-in-class", L"no-expiry"} && resumed.next(due) == 0,
           L"S15: wake showed an ended class or missed a still-valid reminder");
    std::cout << "S15 wake delivered only still-valid reminders\n";

    const auto lesson = wake_plan.GetObjectAt(0);
    lesson.Insert(L"id", str(L"msix-class"));
    const auto lesson_due = notification_time(lesson.GetNamedString(L"at"));
    reminders.replace(array({lesson}), {}, lesson_due - 1);
    constexpr auto lead = 10'000'000ULL;
    expect(reminders.next(lesson_due - lead, lead) == lesson_due - lead,
           L"S15: MSIX timer did not arm before the native delivery time");
    reminders.deliver(lesson_due - lead, [&](const auto& item) {
        winrt::Windows::Data::Xml::Dom::XmlDocument xml;
        xml.LoadXml(L"<toast><visual><binding template=\"ToastGeneric\"><text>课程</text></binding></visual></toast>");
        const auto system_due = utc_now() + 60 * lead;
        const auto duration = notification_expiry(item).value() - lesson_due;
        const auto id = item.GetNamedString(L"id");
        const auto toast = make_scheduled_toast(xml, system_due, system_due + duration, id);
        const auto expiry = toast.ExpirationTime();
        expect(toast.DeliveryTime() == toast_time(system_due) && expiry &&
               expiry.Value() == toast_time(system_due + 105 * 60 * lead),
               L"S15: native scheduled toast did not preserve the class end time");
        expect(toast.Tag() == id, L"S16: native scheduled toast did not keep the NotificationSpec ID");
        cache.remember_toast(0, L"{915B6DA8-C575-4303-B658-B641CB1542E0}", id);
        return true;
    }, {}, lead);
    expect(reminders.next(lesson_due, lead) == 0, L"S15: due reminder was not handed to the MSIX scheduler");
    std::cout << "S15 scheduled toast carries the class end time\n";
    std::vector<std::wstring> removed;
    const auto revoke = [&](const auto& active) {
        cache.revoke_reminder_toasts(0, active, [&](auto tag) { removed.emplace_back(tag); });
    };
    reminders.replace(array({lesson}), {}, lesson_due);
    reminders.reconcile(revoke);
    expect(removed.empty(), L"S16: republishing an unexpired reminder retracted its Toast");
    reminders.replace(JsonArray(), {}, lesson_due);
    reminders.reconcile(revoke);
    expect(removed == std::vector<std::wstring>{L"msix-class"}, L"S16: turning off reminders left a Toast scheduled");
    std::cout << "S16 preserves the native Toast ID and retracts only the removed reminder\n";

    BalloonSlot balloon;
    balloon.submitted(L"superjlu://tab/schedule");
    expect(balloon.busy() && balloon.clicked().empty(), L"R3W-7: a queued balloon was treated as visible");
    balloon.submitted(L"superjlu://tab/schedule");
    balloon.shown();
    expect(!balloon.submitted(L"superjlu://tab/grades"), L"R3W-7: queued item replaced visible link");
    expect(balloon.busy() && balloon.clicked() == L"superjlu://tab/schedule",
           L"R3W-7: visible notification link was lost");
    balloon.submitted(L"superjlu://tab/grades");
    balloon.shown();
    expect(balloon.clicked() == L"superjlu://tab/grades", L"R3W-7: clicked the wrong notification link");
    std::cout << "R3W-7 portable notification link belongs to the visible balloon\n";
    test_recovery(dir / guid, service);
}
