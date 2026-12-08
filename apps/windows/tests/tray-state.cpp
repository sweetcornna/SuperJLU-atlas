#include "tray-state.h"

#include <wincred.h>
#include <objbase.h>
#include <iostream>

using namespace atlas;

static void expect(bool condition, const wchar_t* message) {
    require(condition, L"test", message);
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

    cache.set_cache(L"snapshot", snapshot);
    cache.set_cache(L"reminders", plan);
    const auto snapshot_file = dir / L"tray-test/store/v-snapshot.enc";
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
    cache.set_cache(L"snapshot", snapshot);
    const auto reminders_file = dir / L"tray-test/store/v-reminders.enc";
    auto corrupt_reminders = read_file(reminders_file).value();
    corrupt_reminders.back() ^= 1;
    atomic_write(reminders_file, corrupt_reminders);
    expect(!restore_tray_record(cache, L"reminders", [](const auto&) {}),
           L"R3W-2: corrupt reminders restored");
    expect(restore_tray_record(cache, L"snapshot", [&](const auto& value) {
        expect(value.GetObject().GetNamedNumber(L"v") == 2, L"R3W-2: good snapshot lost");
    }), L"R3W-2: good snapshot not restored");
    cache.set_cache(L"reminders", plan);
    std::cout << "R3W-2 corrupt tray cache recovery is independent and read only\n";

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
    expect(!tray_coverage_expired(L"2026-02-01", L"2026-02-01T23:59:59") &&
           tray_coverage_expired(L"2026-02-01", L"2026-02-02T00:00:00"),
           L"coveredThrough display changed at the wrong time");
    std::cout << "R3W-4 term boundary and Shanghai coverage expiry notifications\n";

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
    rollback.replace(plan);
    rollback.deliver(due - 1, deliver);
    rollback.deliver(due, deliver);
    expect(delivered == 1, L"R3W-5: clock rollback repeated a delivered ID");
    std::cout << "R3W-5 unavailable delivery, restart, and clock rollback\n";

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
}
