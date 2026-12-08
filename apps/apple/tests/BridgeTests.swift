import Foundation
import Security
import UserNotifications
import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif
import XCTest
import zlib

final class BridgeTests: XCTestCase {
    @MainActor
    func testStalePublicationAfterResetReturnsConflict() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        #if os(iOS)
        let snapshots = SnapshotStore(service: fixture.keys.service)
        #else
        let snapshots = SnapshotStore(root: fixture.root)
        #endif
        func host() -> AppleHost {
            AppleHost(platform: "headless", store: DiskStore(root: fixture.root, keys: fixture.keys))
        }
        let publisher = host()
        let other = host()
        try await publisher.store.set("core_state", "old", encrypted: true)
        let read = try await publisher.store.getVersioned("core_state")
        let basis = try XCTUnwrap(read["rev"] as? Int)
        let snapshot: [String: Any] = ["v": 2, "timezone": "Asia/Shanghai", "sessions": [], "strings": [:], "theme": [:]]
        _ = try await publisher.call("widget.publish", [snapshot, basis])
        try await other.store.set("core_state", "unrelated change", encrypted: true)
        XCTAssertNotNil(snapshots.read())
        _ = try await other.call("store.clearAll", [])
        let stale = await publisher.reply(["id": 1, "op": "widget.publish", "args": [snapshot, basis]])
        XCTAssertEqual((stale["error"] as? [String: String])?["code"], "conflict")
        XCTAssertNil(snapshots.read())
        #if os(macOS)
        let script = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "core.iife", withExtension: "js"))
        let runtime = try CoreRuntime(script: script, host: publisher)
        let jsCode = try await runtime.run("""
            try { await HostBridge.widget.publish(\(String(decoding: try encodedJSON(snapshot), as: UTF8.self)), \(basis)); }
            catch (error) { return error.code; }
            """)
        XCTAssertEqual(jsCode.toString(), "conflict")
        #endif
    }

    @MainActor
    func testInFlightSystemRegistrationIsWithdrawnAndCurrentPlanReplayed() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let first = DiskStore(root: fixture.root, keys: fixture.keys)
        let other = DiskStore(root: fixture.root, keys: fixture.keys)
        let system = FixtureNotificationCenter()
        let publisher = Notifications(store: first, test: true, center: system.delivery)
        let started = expectation(description: "Old system registration was submitted")
        system.delayNextAdd { started.fulfill() }

        let fire = Date.now.addingTimeInterval(3600).ISO8601Format()
        func plan(_ title: String) -> [[String: Any]] { [["id": "same-id", "at": fire, "title": title, "body": "Fixture"]] }
        let initial = try await first.getVersioned("core_state")
        let oldBasis = try XCTUnwrap(initial["rev"] as? Int)
        let schedule = Task { try await publisher.schedule(plan("old"), basis: oldBasis) }
        await fulfillment(of: [started], timeout: 5)
        let late = try XCTUnwrap(system.delayedIdentifier)
        let journal = fixture.root.appendingPathComponent("notification-deliveries.json")
        XCTAssertTrue(String(decoding: try Data(contentsOf: journal), as: UTF8.self).contains(late))
        try await other.clearAll()
        let fresh = try await other.getVersioned("core_state")
        let newBasis = try XCTUnwrap(fresh["rev"] as? Int)
        try await other.publishNotificationPlan(plan("new"), basis: newBasis)
        system.completeDelayedAdd()
        _ = try await schedule.value
        XCTAssertEqual(system.requests.map { $0.content.title }, ["new"])
        XCTAssertEqual(system.requests.map(\.identifier), [late])
        XCTAssertTrue(system.removed.contains(late))
        let allowed = try await first.permitsNotification(late)
        XCTAssertTrue(allowed)

        let host = AppleHost(platform: "test", store: first, notificationCenter: system.delivery)
        let ui = TestUI()
        ui.capabilities = ["schedule-notifications"]
        host.ui = ui
        let stale = await host.reply(["id": 1, "op": "notify.schedule", "args": [plan("stale"), oldBasis]])
        XCTAssertEqual((stale["error"] as? [String: String])?["code"], "conflict")
        XCTAssertEqual(system.requests.map { $0.content.title }, ["new"])
        try await other.set("core_state", "unrelated change", encrypted: true)
        let reopened = Notifications(store: other, test: true, center: system.delivery)
        try await reopened.resumeSchedule()
        XCTAssertEqual(system.requests.map { $0.content.title }, ["new"])
        let notice = try Notice(["id": "same-id", "title": "immediate", "body": "fixture"])
        try await reopened.show(notice)
        try await reopened.show(notice)
        XCTAssertEqual(system.requests.filter { $0.content.title == "immediate" }.count, 1)
        let epoch = try await other.notificationEpoch()
        try await other.set("core_state", ["forgotten": ["fixture"]], encrypted: true)
        let submitted = try await other.beginNotification("stale-show", epoch: epoch) {
            XCTFail("A queued notification from before forgetting the account must not reach the system")
        }
        XCTAssertFalse(submitted)
    }

    @MainActor
    func testRepublishingRemindersAfterWakeKeepsOnlyActiveRegisteredReminders() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let store = DiskStore(root: fixture.root, keys: fixture.keys)
        let system = FixtureNotificationCenter()
        var now = try XCTUnwrap(SchoolTime.parse("2027-03-01T09:30:00"))
        let notices = Notifications(store: store, test: true, center: system.delivery, now: { now })
        func reminder(_ id: String, at: String = "09:55:00", end: String = "10:45:00", room: String = "甲楼") -> [String: Any] {
            ["id": id, "title": id, "body": room,
             "at": "2027-03-01T" + at, "expiresAt": "2027-03-01T" + end]
        }
        let pending = reminder("pending")
        let delivered = reminder("delivered")
        let expired = reminder("expired", end: "10:05:00")
        _ = try await notices.schedule([pending, delivered, expired, reminder("cancelled"),
                                        reminder("future", at: "10:55:00", end: "11:45:00")], basis: nil)
        let originalDelivery = try XCTUnwrap(system.requests.first { $0.content.title == "delivered" })
        let originalCount = system.added.count
        system.deliver(originalDelivery.identifier)

        now = try XCTUnwrap(SchoolTime.parse("2027-03-01T10:05:00"))
        let reopenedStore = DiskStore(root: fixture.root, keys: fixture.keys)
        let reopened = Notifications(store: reopenedStore, test: true, center: system.delivery, now: { now })
        let started = ContinuousClock.now
        let result = try await reopened.schedule([pending, delivered, expired, reminder("never-registered", at: "10:05:00"),
                                                  reminder("future", at: "10:50:00", end: "11:45:00", room: "乙楼")], basis: nil)
        print("A9-1 S16 republish: \(started.duration(to: .now))")

        XCTAssertEqual(Set(system.requests.map(\.content.title)), ["pending", "future"])
        XCTAssertEqual(Set(system.requests.map(\.identifier)), ["pending", "future"])
        XCTAssertEqual(system.deliveredRequests.map(\.identifier), [originalDelivery.identifier])
        XCTAssertEqual(originalDelivery.identifier, "delivered")
        XCTAssertEqual(system.requests.first { $0.identifier == "future" }?.content.body, "乙楼")
        XCTAssertEqual(Array(system.added.dropFirst(originalCount)), ["future"])
        XCTAssertEqual(result["scheduled"] as? Int, 1)
        XCTAssertEqual(result["remaining"] as? Int, 0)
        for id in ["pending", "delivered"] {
            let permitted = try await reopenedStore.permitsNotification(id)
            XCTAssertTrue(permitted)
        }

        system.deliver("pending")
        try await reopened.resumeSchedule()
        XCTAssertEqual(Set(system.deliveredRequests.map(\.identifier)), ["pending", "delivered"])
        XCTAssertEqual(system.requests.map(\.identifier), ["future"])
        _ = try await reopened.schedule([], basis: nil)
        XCTAssertTrue(system.requests.isEmpty)
        XCTAssertTrue(system.deliveredRequests.isEmpty)
    }

    @MainActor
    func testRepublishingRetainsDueRemindersRegisteredByOlderAppleBuilds() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let store = DiskStore(root: fixture.root, keys: fixture.keys)
        let system = FixtureNotificationCenter()
        let plan = [["id": "class.1", "title": "课", "body": "甲楼",
                     "at": "2027-03-01T09:55:00", "expiresAt": "2027-03-01T10:45:00"]]
        try await store.publishNotificationPlan(plan, basis: nil)
        let previous = try await store.notificationPlan()
        let stamp = try XCTUnwrap(previous.stamp)
        let initial = try XCTUnwrap(SchoolTime.parse("2027-03-01T09:30:00"))
        let request = try XCTUnwrap(Notifications.scheduleRequests(plan, now: initial).first)
        let oldID = "superjlu.test.schedule.\(previous.epoch.generation).\(stamp.inode).\(stamp.seconds).\(stamp.nanoseconds).class.1"
        let oldRequest = UNNotificationRequest(identifier: oldID, content: request.content, trigger: request.trigger)
        let registered = try await store.beginNotification(oldID, epoch: previous.epoch, plan: previous) {
            system.delivery.add(oldRequest) { _ in }
        }
        XCTAssertTrue(registered)

        let now = try XCTUnwrap(SchoolTime.parse("2027-03-01T10:05:00"))
        let reopened = Notifications(store: DiskStore(root: fixture.root, keys: fixture.keys), test: true,
                                     center: system.delivery, now: { now })
        _ = try await reopened.schedule(plan, basis: nil)
        XCTAssertEqual(system.requests.map(\.identifier), [oldID])
        XCTAssertEqual(system.added, [oldID])
        let permitted = try await store.permitsNotification(oldID)
        XCTAssertTrue(permitted)

        _ = try await reopened.schedule([], basis: nil)
        XCTAssertTrue(system.requests.isEmpty)
    }

    #if os(macOS)
    @MainActor
    func testMacRemindersExpireOnScheduleResume() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let store = DiskStore(root: fixture.root, keys: fixture.keys)
        let system = FixtureNotificationCenter()
        var now = try XCTUnwrap(SchoolTime.parse("2027-03-01T07:30:00"))
        let notices = Notifications(store: store, test: true, center: system.delivery, now: { now })
        let plan: [[String: Any]] = [
            ["id": "ended-pending", "title": "已下课（待投递）", "body": "08:00 · 甲楼",
             "at": "2027-03-01T07:55:00", "expiresAt": "2027-03-01T08:45:00"],
            ["id": "ended-delivered", "title": "已下课（已投递）", "body": "08:00 · 乙楼",
             "at": "2027-03-01T07:55:00", "expiresAt": "2027-03-01T08:45:00"],
            ["id": "in-class", "title": "还在上课", "body": "08:30 · 丙楼",
             "at": "2027-03-01T08:25:00", "expiresAt": "2027-03-01T09:15:00"],
            ["id": "upcoming", "title": "还没开课", "body": "10:00 · 丁楼",
             "at": "2027-03-01T09:55:00", "expiresAt": "2027-03-01T10:45:00"],
            ["id": "legacy", "title": "旧版提醒", "body": "08:00 · 甲楼", "at": "2027-03-01T07:55:00"],
        ]
        _ = try await notices.schedule(plan, basis: nil)
        let scheduled = Dictionary(uniqueKeysWithValues: system.requests.map { ($0.content.title, $0.identifier) })
        XCTAssertEqual(scheduled.count, 5)
        for title in ["已下课（已投递）", "旧版提醒"] {
            system.deliver(try XCTUnwrap(scheduled[title]))
        }

        now = try XCTUnwrap(SchoolTime.parse("2027-03-01T08:45:00"))
        let reopened = Notifications(store: DiskStore(root: fixture.root, keys: fixture.keys), test: true,
                                     center: system.delivery, now: { now })
        let started = ContinuousClock.now
        try await reopened.resumeSchedule()
        print("S15 reminder reconciliation: \(started.duration(to: .now))")
        XCTAssertEqual(Set(system.requests.map(\.identifier)),
                       Set(try ["还在上课", "还没开课"].map { try XCTUnwrap(scheduled[$0]) }))
        XCTAssertEqual(system.deliveredRequests.map(\.identifier), [try XCTUnwrap(scheduled["旧版提醒"])])
        XCTAssertEqual(system.removed, Set(try ["已下课（待投递）", "已下课（已投递）"].map { try XCTUnwrap(scheduled[$0]) }))
    }
    #endif

    @MainActor
    func testClearAllResumesAfterEveryDestructiveStep() async throws {
        let firstArchive = "quarantine-1-corrupt-first"
        let secondArchive = "quarantine-2-corrupt-second"
        var steps = ["intent", "metadata", "snapshot", "archive", firstArchive, secondArchive, "notifications"]
        #if os(macOS)
        steps += ["snapshot-invalidated", "binding"]
        #else
        steps += ["shared-key-marker", "snapshot-delete"]
        #endif
        let started = ContinuousClock.now
        for step in steps {
            let fixture = try IsolatedStorage()
            defer { fixture.remove() }
            let interrupted = DiskStore(root: fixture.root, keys: fixture.keys, cleanupStep: {
                if $0 == step { throw InjectedExit() }
            })
            try await interrupted.set("core_state", "old", encrypted: true)
            let before = try await interrupted.getVersioned("core_state")
            for folder in [firstArchive, secondArchive] {
                try privateDirectory(fixture.root.appendingPathComponent(folder))
            }
            let snapshot: [String: Any] = ["v": 2, "timezone": "Asia/Shanghai", "sessions": [], "theme": [:], "strings": [:]]
            _ = try await interrupted.publishSnapshot(snapshot, basis: before["rev"] as? Int)
            let system = FixtureNotificationCenter()
            let publisher = Notifications(store: interrupted, test: true, center: system.delivery)
            let future = Date.now.addingTimeInterval(3600).ISO8601Format()
            _ = try await publisher.schedule([["id": "fixture", "at": future, "title": "fixture", "body": "fixture"]],
                                             basis: before["rev"] as? Int)
            let identifier = try XCTUnwrap(system.requests.first?.identifier)
            let state = fixture.root.appendingPathComponent("store-state.json")
            try Data("{".utf8).write(to: state, options: .atomic)
            let intent = fixture.root.appendingPathComponent("store-cleanup.json")
            do {
                try await interrupted.clearAll()
                XCTFail("Missed cleanup crash point: \(step)")
            } catch is InjectedExit {}
            let data = try Data(contentsOf: intent)
            XCTAssertTrue(String(decoding: data, as: UTF8.self).contains(identifier))
            let reopened = DiskStore(root: fixture.root, keys: fixture.keys)
            let after = try await reopened.getVersioned("core_state")
            XCTAssertTrue(after["value"] is NSNull, step)
            XCTAssertGreaterThan(try XCTUnwrap(after["rev"] as? Int), try XCTUnwrap(before["rev"] as? Int), step)
            #if os(iOS)
            await reopened.maintainSnapshot()
            #endif
            XCTAssertNil(reopened.snapshots.read(), step)
            XCTAssertFalse(FileManager.default.fileExists(atPath: intent.path), step)
            for folder in [firstArchive, secondArchive] {
                XCTAssertFalse(FileManager.default.fileExists(atPath: fixture.root.appendingPathComponent(folder).path), step)
            }
            let notices = Notifications(store: reopened, test: true, center: system.delivery)
            try await notices.resumeSchedule()
            XCTAssertTrue(system.requests.isEmpty, step)
            XCTAssertTrue(system.removed.contains(identifier), step)
        }
        print("R7A-5 resumed clearAll at \(steps.count) boundaries in \(started.duration(to: .now))")
    }

    @MainActor
    func testSameGenerationForgetCleanupNotifiesOtherInstanceAfterRecovery() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let interrupted = DiskStore(root: fixture.root, keys: fixture.keys, cleanupStep: {
            if $0 == "plan" { throw InjectedExit() }
        })
        try await interrupted.set("core_state", ["saved": true], encrypted: true)
        let observer = DiskStore(root: fixture.root, keys: fixture.keys)
        let host = AppleHost(platform: "test", store: observer)
        _ = try await observer.changedNames()
        let changed = expectation(description: "The observer sees the completed forget at the same generation")
        host.event = { payload in
            if payload["names"] as? [String] == ["core_state"] { changed.fulfill() }
        }
        do {
            _ = try await interrupted.compareAndSet("core_state", 1, ["forgotten": ["test"]])
            XCTFail("Missed forget crash point")
        } catch is InjectedExit {}
        let recovered = DiskStore(root: fixture.root, keys: fixture.keys)
        let result = try await recovered.getVersioned("core_state")
        XCTAssertEqual(result["rev"] as? Int, 2)
        XCTAssertEqual((result["value"] as? [String: [String]])?["forgotten"], ["test"])
        await fulfillment(of: [changed], timeout: 5)
    }

    @MainActor
    func testClearAllAdvancesPastCorruptArchiveMetadata() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }

        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        let host = AppleHost(platform: "headless", store: disk)
        _ = try await host.call("store.clearAll", [])
        try await disk.set("core_state", ["account": "fixture"], encrypted: true)
        let prior = try await disk.getVersioned("core_state")
        let state = fixture.root.appendingPathComponent("store-state.json")
        try Data("{".utf8).write(to: state, options: .atomic)
        #if os(macOS)
        try Data("{".utf8).write(to: fixture.root.appendingPathComponent("store-keychain"))
        #endif
        _ = try await host.call("store.clearAll", [])
        let current = try await disk.getVersioned("core_state")
        XCTAssertTrue(current["value"] is NSNull)
        XCTAssertGreaterThan(try XCTUnwrap(current["rev"] as? Int), try XCTUnwrap(prior["rev"] as? Int))
        let stale = try await disk.compareAndSet("core_state", XCTUnwrap(prior["rev"] as? Int), "stale")
        XCTAssertNil(stale)
        let quarantine = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: fixture.root, includingPropertiesForKeys: nil)
            .first { $0.lastPathComponent.hasPrefix("quarantine-metadata-") })
        XCTAssertEqual(try Data(contentsOf: quarantine.appendingPathComponent("store-state.json")), Data("{".utf8))
        #if os(macOS)
        XCTAssertEqual(try Data(contentsOf: quarantine.appendingPathComponent("store-keychain")), Data("{".utf8))
        #endif
    }

    @MainActor
    func testProductionBootErrorConfirmationClearsUnreadableArchiveAndReloads() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        try await disk.set("core_state", ["account": "fixture"], encrypted: true)
        let system = FixtureNotificationCenter()
        let publisher = Notifications(store: disk, test: true, center: system.delivery)
        let future = Date.now.addingTimeInterval(3600).ISO8601Format()
        _ = try await publisher.schedule([["id": "old", "at": future, "title": "old", "body": "old"]], basis: nil)
        let reminder = try XCTUnwrap(system.requests.first?.identifier)
        let withdrawn = expectation(description: "The scheduled reminder was withdrawn")
        system.onRemove { if $0.contains(reminder) { withdrawn.fulfill() } }
        try await disk.set("sentinel", "old archive", encrypted: true)
        let active = disk.directory.appendingPathComponent("core_state.enc")
        try Data("JLUT1".utf8).write(to: active, options: .atomic)
        #if os(iOS)
        // A mixed legacy migration makes startup return crypto before automatic isolation can run.
        let privateKey = try XCTUnwrap(fixture.keys.read())
        let sharedKey = Data(repeating: 42, count: 32)
        try fixture.keys.sharedItem.add(sharedKey)
        for (name, key) in [("private-record", privateKey), ("shared-record", sharedKey)] {
            try JLUT1.seal(Data("true".utf8), name: name, key: key)
                .write(to: disk.directory.appendingPathComponent(name + ".enc"))
        }
        let program = Bundle.main
        let keys = fixture.keys
        #else
        let program = try XCTUnwrap(Bundle(url: Bundle(for: Self.self).bundleURL
            .deletingLastPathComponent().appendingPathComponent("SuperJLU.app")))
        // The archived data survived, but the account's key disappeared from the isolated keychain.
        try fixture.removeStorageKey()
        let keychain = try XCTUnwrap(fixture.keys.keychain)
        let keys = Keychain(service: fixture.keys.service, userKeychains: { [keychain] })
        #endif
        let reopen = DiskStore(root: fixture.root, keys: keys)
        #if os(macOS)
        let platform = "macos"
        #else
        let platform = "ios"
        #endif
        let host = AppleHost(platform: platform, store: reopen, bundle: program,
                             legacyRoot: fixture.root.appendingPathComponent("legacy"), loopbackPort: 1,
                             legacyKeys: fixture.keys, notificationCenter: system.delivery)
        let ui = TestUI()
        host.ui = ui
        let directory = try XCTUnwrap(program.resourceURL).appendingPathComponent("ui")
        let started = ContinuousClock.now
        let shell = WebShell(bridge: host, directory: directory, elapsed: { 0 }, readyTimeout: .seconds(25))
        #if os(macOS)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 650),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = shell.web
        window.orderBack(nil)
        defer { window.orderOut(nil) }
        #else
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let controller = UIViewController()
        controller.view = shell.web
        window.rootViewController = controller
        window.isHidden = false
        defer { window.isHidden = true }
        #endif
        func waitForPage(_ script: String) async throws {
            let deadline = ContinuousClock.now + .seconds(10)
            while ContinuousClock.now < deadline {
                if (try? await shell.web.evaluateJavaScript(script)) as? Bool == true { return }
                try await Task.sleep(for: .milliseconds(25))
            }
            throw HostFailure("timeout", "The production WebView did not reach: " + script)
        }
        try await waitForPage("document.documentElement.dataset.failed === 'init'")
        let details = try await shell.web.evaluateJavaScript("document.querySelector('.boot-error-diag').textContent") as? String
        XCTAssertTrue(details?.contains("错误代码: crypto") == true, "\(details ?? "")")
        ui.onReady = { shell.ready() }
        let clearing = ContinuousClock.now
        _ = try await shell.web.evaluateJavaScript("""
            [...document.querySelectorAll('button')].find(b => b.textContent === '重置本地数据…').click();
            [...document.querySelectorAll('button')].find(b => b.textContent === '确认重置').click();
            """)
        try await waitForPage("!document.documentElement.dataset.failed && window.__sj?.app.state.get().ready === true && Boolean(document.querySelector('#app')?.firstElementChild)")
        await fulfillment(of: [withdrawn], timeout: 5)
        print("R7A-1 production boot failure: \(started.duration(to: clearing)); clear and reload: \(clearing.duration(to: .now))")
        XCTAssertFalse(FileManager.default.fileExists(atPath: disk.directory.appendingPathComponent("sentinel.enc").path))
        let value = try await reopen.get("core_state", encrypted: true)
        XCTAssertNil((value as? [String: Any])?["account"])
    }

    @MainActor
    func testClearAllLeavesKeysAndInvalidatesCASWhenArchiveCannotBeOpened() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        #if os(iOS)
        let snapshots = SnapshotStore(service: fixture.keys.service)
        #else
        let snapshots = SnapshotStore(root: fixture.root)
        #endif
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        let host = AppleHost(platform: "test", store: disk)
        let firstKey = Data(0..<32)
        try fixture.keys.add(firstKey)
        try await disk.set("core_state", "old", encrypted: true)
        try await disk.set("notification-plan", [], encrypted: true)
        let prior = try await disk.getVersioned("core_state")
        let absent = try await disk.getVersioned("other")
        let oldRevision = try XCTUnwrap(prior["rev"] as? Int)
        let absentRevision = try XCTUnwrap(absent["rev"] as? Int)
        let quarantine = fixture.root.appendingPathComponent("quarantine-1-corrupt-test")
        try privateDirectory(quarantine)
        let state = fixture.root.appendingPathComponent("store-state.json")
        try encodedJSON(["generation": 0, "pending": ["generation": 0, "reason": "corrupt"]]).write(to: state)
        _ = try await host.call("widget.publish", [["v": 2, "timezone": "Asia/Shanghai", "sessions": [],
                                                   "strings": [:], "theme": ["light": [:], "dark": [:]]]])
        XCTAssertNotNil(snapshots.read())
        #if os(iOS)
        let secondKey = Data(repeating: 42, count: 32)
        try fixture.keys.sharedItem.add(secondKey)
        try JLUT1.seal(Data("true".utf8), name: "shared", key: secondKey)
            .write(to: disk.directory.appendingPathComponent("shared.enc"))
        #else
        XCTAssertEqual(SecKeychainSetUserInteractionAllowed(false), errSecSuccess)
        XCTAssertEqual(SecKeychainLock(try XCTUnwrap(fixture.keys.keychain)), errSecSuccess)
        #endif

        let reopen = DiskStore(root: fixture.root, keys: fixture.keys)
        let reset = AppleHost(platform: "test", store: reopen)
        #if os(iOS)
        let ui = TestUI()
        reset.ui = ui
        #endif
        let blocked = await reset.reply(["id": 1, "op": "store.getVersioned", "args": ["core_state"]])
        XCTAssertEqual((blocked["error"] as? [String: String])?["code"], "crypto")
        let changed = XCTestExpectation(description: "The other host sees both removed records")
        host.event = { payload in
            if (payload["names"] as? [String])?.contains("core_state") == true { changed.fulfill() }
        }
        let clearStarted = ContinuousClock.now
        let cleared = await reset.reply(["id": 2, "op": "store.clearAll", "args": []])
        print("R6P-2 bridge clearAll: \(clearStarted.duration(to: .now))")
        XCTAssertEqual(cleared["ok"] as? Bool, true, "\(cleared)")
        guard cleared["ok"] as? Bool == true else { return }
        await fulfillment(of: [changed], timeout: 5)
        XCTAssertFalse(FileManager.default.fileExists(atPath: quarantine.path))
        XCTAssertNil(snapshots.read())
        let notice = try await reopen.pendingReset()
        XCTAssertNil(notice)
        let names = try await reset.call("store.list", []) as? [String]
        XCTAssertEqual(names, [])
        for (name, revision) in [("core_state", oldRevision), ("other", absentRevision)] {
            let stale = try await reset.call("store.compareAndSet", [name, revision, "stale"])
            XCTAssertTrue(stale is NSNull)
        }
        let before = try await reopen.getVersioned("core_state")
        let emptyChanged = XCTestExpectation(description: "The empty archive also changed generation")
        host.event = { payload in
            if payload["names"] as? [String] == ["core_state"] { emptyChanged.fulfill() }
        }
        _ = try await reset.call("store.clearAll", [])
        await fulfillment(of: [emptyChanged], timeout: 5)
        let after = try await reopen.getVersioned("core_state")
        XCTAssertEqual(after["rev"] as? Int, try XCTUnwrap(before["rev"] as? Int) + (1 << 32))
        #if os(macOS)
        try fixture.unlock()
        #else
        XCTAssertEqual(try fixture.keys.sharedItem.read(), secondKey)
        #endif
        XCTAssertEqual(try fixture.keys.read(), firstKey)
        try await reopen.set("core_state", "fresh", encrypted: true)
        let fresh = try await reopen.get("core_state", encrypted: true)
        XCTAssertEqual(fresh as? String, "fresh")


    }

    @MainActor
    func testBridgeEnvelopesAndOperations() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let server = try await LocalHTTP.start()
        defer { server.stop() }
        #if os(iOS)
        let snapshots = SnapshotStore(service: fixture.keys.service)
        #else
        let snapshots = SnapshotStore(root: fixture.root)
        #endif
        let host = AppleHost(platform: "test", store: DiskStore(root: fixture.root, keys: fixture.keys),
                             legacyRoot: fixture.root.appendingPathComponent("legacy"),
                             loopbackPort: Int(server.port))
        let ui = TestUI()
        host.ui = ui

        func invoke(_ op: String, _ args: [Any] = [], code: String? = nil) async -> Any {
            let reply = await host.reply(["id": op, "op": op, "args": args])
            XCTAssertEqual(reply["id"] as? String, op)
            XCTAssertEqual(reply["ok"] as? Bool, code == nil, "\(op): \(reply)")
            if let code { XCTAssertEqual((reply["error"] as? [String: String])?["code"], code) }
            return reply["result"] ?? null
        }

        let info = await invoke("info") as? [String: Any]
        XCTAssertEqual(info?["platform"] as? String, "test")
        XCTAssertEqual(info?["textScale"] as? Int, 1)
        XCTAssertTrue((info?["capabilities"] as? [String])?.contains("store-cas") == true)
        _ = await invoke("store.set", ["bridge", ["a", true, 1]])
        let record = await invoke("store.get", ["bridge"]) as? [NSObject]
        XCTAssertEqual(record?.count, 3)
        let list = await invoke("store.list") as? [String]
        XCTAssertEqual(list, ["bridge"])
        _ = await invoke("store.delete", ["bridge"])
        let deleted = await invoke("store.get", ["bridge"])
        XCTAssertTrue(deleted is NSNull)
        _ = await invoke("prefs.set", ["theme", "dark"])
        let preference = await invoke("prefs.get", ["theme"]) as? String
        XCTAssertEqual(preference, "dark")
        _ = await invoke("store.get", ["../escape"], code: "denied")
        _ = await invoke("http.request", [["method": "GET", "url": "http://127.0.0.1:\(server.port)/echo",
                                           "headers": [[String]](), "timeoutMs": 3000]])
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGD4/x8AAwMB/zKHA2oAAAAASUVORK5CYII="
        let gray = await invoke("image.decodeGray", [png]) as? [String: Any]
        XCTAssertEqual(gray?["width"] as? Int, 2)
        XCTAssertEqual(gray?["height"] as? Int, 2)
        XCTAssertEqual(Data(base64Encoded: gray?["pixels"] as? String ?? ""), Data([0, 0, 255, 255]))
        // REV1-10: test the threshold independently on each raw RGB channel and preserve hidden RGB.
        let rgba = "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAH0lEQVR4nGMwNDT8b8TA8J/BCIgZGIz+AwUYjAwNGwBcEwbNqMrdKQAAAABJRU5ErkJggg=="
        let mask = await invoke("image.decodeGray", [rgba, ["mask": "rgb-lt-50"]]) as? [String: Any]
        XCTAssertEqual(Data(base64Encoded: mask?["pixels"] as? String ?? "").map(Array.init), [0, 255, 255, 255, 0, 255])

        let snapshot: [String: Any] = ["v": 2, "timezone": "Asia/Shanghai", "sessions": [],
                                       "strings": [:], "theme": ["light": [:], "dark": [:]]]
        XCTAssertNil(snapshots.read())
        _ = await invoke("widget.publish", [snapshot])
        XCTAssertEqual(snapshots.read()?.v, 2)
        #if os(iOS)
        let large = String(repeating: "模拟课程", count: 3_000)
        var largeSnapshot = snapshot
        largeSnapshot["strings"] = ["fixture": large]
        _ = await invoke("widget.publish", [largeSnapshot])
        let stored = try XCTUnwrap(snapshots.item.read())
        XCTAssertLessThan(stored.count, SnapshotRecord.compressionThreshold)
        XCTAssertEqual(snapshots.read()?.strings, ["fixture": large])
        try fixture.assertItem(account: snapshots.item.account, shared: true)
        #else
        let stored = try Data(contentsOf: snapshots.url)
        #endif
        // plat-7.3(2): the v1 Android parser accepted any version.
        for version in [1, 99] {
            _ = await invoke("widget.publish", [snapshot.merging(["v": version]) { _, new in new }], code: "denied")
        }
        #if os(iOS)
        XCTAssertEqual(try snapshots.item.read(), stored)
        try snapshots.item.replace(Data("LZFSE".utf8))
        XCTAssertNil(snapshots.read())
        try snapshots.item.replace(encodedJSON(snapshot.merging(["v": 99]) { _, new in new }))
        XCTAssertNil(snapshots.read())
        #else
        XCTAssertEqual(try Data(contentsOf: snapshots.url), stored)
        #endif
        #if os(macOS)
        _ = await invoke("legacy.list")
        #else
        _ = await invoke("legacy.list", code: "unsupported")
        #endif
        _ = await invoke("legacy.read", ["../denied"], code: {
            #if os(macOS)
            "denied"
            #else
            "unsupported"
            #endif
        }())

        let native: [(String, [Any])] = [
            ("open.url", ["https://example.invalid"]), ("file.save", [["name": "x.txt", "mime": "text/plain", "data": ""]]),
            ("file.pick", [["accept": [".txt"], "maxBytes": 10]]), ("clipboard.write", ["test"]),
            ("clipboard.read", []), ("clipboard.clear", []), ("notify.permission", [false]),
            ("notify.show", [["id": "fixture", "title": "test", "body": "test"]]),
            ("ui.setChrome", [["colorScheme": "dark", "background": "#262624"]]),
            ("ui.haptic", ["light"]), ("ui.setBadge", [0]), ("ui.ready", [])
        ]
        for (op, arguments) in native { _ = await invoke(op, arguments) }
        XCTAssertEqual(ui.calls, native.map(\.0))
        _ = await invoke("notify.schedule", [[]], code: "unsupported")
        _ = await invoke("back.handled", [true], code: "unsupported")
        _ = await invoke("on", code: "unsupported")
        host.ui = nil
        _ = await invoke("file.pick", code: "unsupported")
        let malformed = await host.reply(["id": 42, "op": "info", "args": "not an array"])
        XCTAssertEqual(malformed["id"] as? Int, 42)
        XCTAssertEqual((malformed["error"] as? [String: String])?["code"], "denied")
    }

    @MainActor
    func testVersionedStoreKeepsRevisionsAcrossLegacySetDeleteAndReopen() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let directory = fixture.root.appendingPathComponent("store")
        try privateDirectory(directory)
        let key = try fixture.keys.storageKey(create: true)
        try JLUT1.seal(Data("42".utf8), name: "record", key: key)
            .write(to: directory.appendingPathComponent("record.enc"))

        func makeHost() -> AppleHost {
            AppleHost(platform: "headless", store: DiskStore(root: fixture.root, keys: fixture.keys))
        }
        let first = makeHost()
        let second = makeHost()
        let initial = try await first.call("store.getVersioned", ["record"]) as? [String: Any]
        let legacy = try XCTUnwrap(initial?["rev"] as? Int)
        XCTAssertEqual(initial?["value"] as? Int, 42)
        let set = try await second.call("store.compareAndSet", ["record", legacy, "new"])
        XCTAssertEqual(set as? Int, legacy + 1)
        let stale = try await first.call("store.compareAndSet", ["record", legacy, "stale"])
        XCTAssertTrue(stale is NSNull)
        let value = try await first.call("store.get", ["record"])
        XCTAssertEqual(value as? String, "new")
        _ = try await first.call("store.delete", ["record"])
        let list = try await second.call("store.list", [])
        XCTAssertEqual(list as? [String], [])
        let reopened = makeHost()
        let deleted = try await reopened.call("store.getVersioned", ["record"]) as? [String: Any]
        XCTAssertEqual(deleted?["rev"] as? Int, legacy + 2)
        XCTAssertTrue(deleted?["value"] is NSNull)
        _ = try await second.call("store.set", ["record", ["next": true]])
        let restored = try await reopened.call("store.getVersioned", ["record"]) as? [String: Any]
        XCTAssertEqual(restored?["rev"] as? Int, legacy + 3)
        XCTAssertEqual(restored?["value"] as? [String: Bool], ["next": true])
        let missing = try await second.call("store.getVersioned", ["missing"]) as? [String: Any]
        XCTAssertEqual(missing?["rev"] as? Int, 0)
    }

    @MainActor
    func testMissingAndCorruptCiphertextStartEmpty() async throws {
        for missingKey in [true, false] {
            let fixture = try IsolatedStorage()
            defer { fixture.remove() }
            if !missingKey { _ = try fixture.keys.storageKey(create: true) }
            let directory = fixture.root.appendingPathComponent("store")
            try privateDirectory(directory)
            let record = try JLUT1.seal(Data("42".utf8), name: "record", key: Data(0..<32))
            try record.write(to: directory.appendingPathComponent("record.enc"))
            let disk = DiskStore(root: fixture.root, keys: fixture.keys)

            let host = AppleHost(platform: "headless", store: disk)
            var events: [[String: String]] = []
            host.event = { if let event = $0 as? [String: String] { events.append(event) } }
            let result = try await host.call("store.get", ["record"])
            XCTAssertTrue(result is NSNull)
            XCTAssertTrue(events.isEmpty)
            _ = try await host.call("store.getVersioned", ["core_state"])
            let records = try await disk.list()
            XCTAssertEqual(records, [])
            XCTAssertEqual(events, [["type": "storageReset", "reason": missingKey ? "key-missing" : "corrupt"]])
            let quarantine = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: fixture.root,
                includingPropertiesForKeys: nil).first { $0.lastPathComponent.hasPrefix("quarantine-") })
            XCTAssertEqual(try Data(contentsOf: quarantine.appendingPathComponent("record.enc")), record)
        }
    }

    #if os(iOS)
    @MainActor
    func testClearAllCompletesWhileSnapshotKeychainIsUnavailable() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let system = FixtureNotificationCenter()
        let store = DiskStore(root: fixture.root, keys: fixture.keys, withdraw: system.delivery.remove, cleanupStep: {
            if $0 == "snapshot-delete" { throw KeychainFailure(status: errSecInteractionNotAllowed) }
        })
        let host = AppleHost(platform: "headless", store: store)
        try await store.set("core_state", "old", encrypted: true)
        let before = try await store.getVersioned("core_state")
        let basis = try XCTUnwrap(before["rev"] as? Int)
        let snapshot: [String: Any] = ["v": 2, "timezone": "Asia/Shanghai", "sessions": [], "strings": [:], "theme": [:]]
        _ = try await host.call("widget.publish", [snapshot, basis])
        let quarantine = fixture.root.appendingPathComponent("quarantine-1-corrupt-old")
        try privateDirectory(quarantine)
        try encodedJSON(["generation": 0, "pending": ["generation": 0, "reason": "corrupt"]])
            .write(to: fixture.root.appendingPathComponent("store-state.json"))
        let publisher = Notifications(store: store, test: true, center: system.delivery)
        let future = Date.now.addingTimeInterval(3600).ISO8601Format()
        _ = try await publisher.schedule([["id": "old", "at": future, "title": "Old reminder", "body": "Fixture"]], basis: basis)
        let identifier = try XCTUnwrap(system.requests.first?.identifier)
        let observerStore = DiskStore(root: fixture.root, keys: fixture.keys)
        let observer = AppleHost(platform: "test", store: observerStore)
        let archiveChanged = expectation(description: "The archive commits while snapshot deletion is pending")
        let snapshotChanged = expectation(description: "The snapshot deletion completion notifies the observer")
        var observedPhases = Set<Bool>()
        observer.event = { payload in
            guard (payload["names"] as? [String])?.contains("core_state") == true,
                  let sequence = try await observerStore.changeSequence(),
                  observedPhases.insert(sequence.snapshotPending).inserted else { return }
            if sequence.snapshotPending { archiveChanged.fulfill() }
            else { snapshotChanged.fulfill() }
        }

        let start = ContinuousClock.now
        let cleared = await host.reply(["id": 1, "op": "store.clearAll", "args": []])
        XCTAssertEqual(cleared["ok"] as? Bool, true, "\(cleared)")
        print("iOS clearAll with unavailable snapshot Keychain: \(start.duration(to: .now))")
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.directory.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: quarantine.path))
        XCTAssertEqual(store.snapshots.read()?.archiveGeneration, 0)
        let intent = fixture.root.appendingPathComponent("store-cleanup.json")
        XCTAssertTrue(FileManager.default.fileExists(atPath: intent.path))
        let notice = try await store.pendingReset()
        XCTAssertNil(notice)
        XCTAssertTrue(system.requests.isEmpty)
        XCTAssertTrue(system.removed.contains(identifier))
        await fulfillment(of: [archiveChanged], timeout: 5)

        let empty = try await store.getVersioned("core_state")
        XCTAssertTrue(empty["value"] is NSNull)
        let revision = try XCTUnwrap(empty["rev"] as? Int)
        XCTAssertGreaterThan(revision, basis)
        let stale = try await store.compareAndSet("core_state", basis, "stale")
        XCTAssertNil(stale)
        let fresh = try await store.compareAndSet("core_state", revision, "fresh")
        XCTAssertEqual(fresh, revision + 1)
        let pending = try await store.changeSequence()
        XCTAssertEqual(pending?.snapshotPending, true)

        let reopened = DiskStore(root: fixture.root, keys: fixture.keys)
        await reopened.maintainSnapshot()
        XCTAssertNil(reopened.snapshots.read())
        XCTAssertFalse(FileManager.default.fileExists(atPath: intent.path))
        await fulfillment(of: [snapshotChanged], timeout: 5)
        let finished = try await reopened.changeSequence()
        XCTAssertEqual(finished?.id, pending?.id)
        XCTAssertEqual(finished?.snapshotPending, false)
        let after = try await reopened.getVersioned("core_state")
        XCTAssertEqual(after["value"] as? String, "fresh")
        XCTAssertEqual(after["rev"] as? Int, fresh)
    }

    func testAppRemovesSnapshotFromOlderArchiveGeneration() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        let snapshots = disk.snapshots
        let old: [String: Any] = ["v": 2, "timezone": "Asia/Shanghai", "sessions": [], "strings": [:], "theme": [:]]
        _ = try await disk.publishSnapshot(old, basis: nil)
        let stored = try XCTUnwrap(snapshots.item.read())
        XCTAssertEqual(snapshots.read()?.archiveGeneration, 0)
        try await disk.clearAll()
        try snapshots.item.replace(stored)
        await disk.maintainSnapshot()
        XCTAssertNil(snapshots.read())

        // Snapshots from before generation tagging are treated as generation zero.
        try snapshots.item.replace(encodedJSON(old))
        XCTAssertNotNil(snapshots.read())
        await disk.maintainSnapshot()
        XCTAssertNil(snapshots.read())
        _ = try await disk.publishSnapshot(old, basis: nil)
        await disk.maintainSnapshot()
        XCTAssertEqual(snapshots.read()?.archiveGeneration, 1)
    }

    func testSnapshotRecordRoundTripsAcrossCompressionThreshold() throws {
        let threshold = SnapshotRecord.compressionThreshold
        for size in [0, 1, 255, threshold - 1, threshold, threshold + 1, 65_536, 262_144] {
            let input = Data((0..<size).map { UInt8(truncatingIfNeeded: $0 &* 31) })
            let record = try SnapshotRecord.encode(input)
            if size <= threshold {
                XCTAssertEqual(record, input)
            } else {
                XCTAssertLessThan(record.count, size)
            }
            XCTAssertEqual(try SnapshotRecord.decode(record), input)
        }
    }
    #endif

    func testPNGMaskAcrossRGBAValuesAndScanlineFilters() throws {
        let width = 19, height = 17
        let table: [UInt8] = [0, 1, 48, 49, 50, 51, 254, 255]
        var raw = Data()
        var expected = Data()
        var previous = [UInt8](repeating: 0, count: width * 4)
        var state: UInt32 = 197
        for y in 0..<height {
            let row = previous.indices.map { _ -> UInt8 in
                state = state &* 1664525 &+ 1013904223
                return table[Int(state >> 29)]
            }
            let filter = y % 5
            raw.append(UInt8(filter))
            for i in row.indices {
                let left = i < 4 ? 0 : Int(row[i - 4])
                let above = Int(previous[i])
                let upperLeft = i < 4 ? 0 : Int(previous[i - 4])
                let estimate = left + above - upperLeft
                let paeth = [left, above, upperLeft].enumerated().min {
                    (abs($0.element - estimate), $0.offset) < (abs($1.element - estimate), $1.offset)
                }!.element
                raw.append(row[i] &- UInt8([0, left, above, (left + above) / 2, paeth][filter]))
            }
            for x in stride(from: 0, to: row.count, by: 4) {
                expected.append(row[x..<(x + 3)].allSatisfy { $0 < 50 } ? 0 : 255)
            }
            previous = row
        }

        var size = compressBound(UInt(raw.count))
        var compressed = [UInt8](repeating: 0, count: Int(size))
        let result = raw.withUnsafeBytes { source in
            compress(&compressed, &size, source.bindMemory(to: UInt8.self).baseAddress, UInt(source.count))
        }
        XCTAssertEqual(result, Z_OK)

        func word(_ value: UInt32) -> Data {
            withUnsafeBytes(of: value.bigEndian) { Data($0) }
        }
        func chunk(_ name: String, _ contents: Data) -> Data {
            let body = Data(name.utf8) + contents
            let checksum = body.withUnsafeBytes { crc32(0, $0.bindMemory(to: UInt8.self).baseAddress, UInt32($0.count)) }
            return word(UInt32(contents.count)) + body + word(UInt32(checksum))
        }
        let header = word(UInt32(width)) + word(UInt32(height)) + Data([8, 6, 0, 0, 0])
        let png = Data([137, 80, 78, 71, 13, 10, 26, 10]) + chunk("IHDR", header)
            + chunk("IDAT", Data(compressed.prefix(Int(size)))) + chunk("IEND", Data())
        let decoded = try GrayImage.decode(png.base64EncodedString(), mask: true)
        XCTAssertEqual(Data(base64Encoded: try XCTUnwrap(decoded["pixels"] as? String)), expected)
    }

    func testSnapshotDatesAndClassBoundaries() throws {
        let data = Data("""
            {"v":2,"timezone":"Asia/Shanghai","sessions":[
                {"start":"2027-01-01T08:00:00","end":"2027-01-01T09:00:00","title":"数学","place":"一教"},
                {"start":"2027-01-02T00:20:00+08:00","end":"2027-01-02T01:00:00+08:00","title":"物理","place":"二教"}
            ],"strings":{},"theme":{}}
            """.utf8)
        let snapshot = try ScheduleSnapshot.decode(data)
        let date = try XCTUnwrap(SchoolTime.parse("2027-01-01T00:00:00Z"))
        XCTAssertEqual(snapshot.sessions.first?.start, date)
        XCTAssertEqual(snapshot.today(at: date).map(\.title), ["数学"])
        XCTAssertEqual(snapshot.nodes(after: date).count, 3)
        XCTAssertEqual(snapshot.currentOrNext(at: date.addingTimeInterval(3600))?.title, "物理")
        let midnight = try XCTUnwrap(SchoolTime.parse("2027-01-02T00:00:00"))
        XCTAssertTrue(snapshot.timelineDates(from: date).contains(midnight))
        XCTAssertEqual(snapshot.today(at: midnight).map(\.title), ["物理"])
        let late = midnight.addingTimeInterval(-1800)
        XCTAssertTrue(snapshot.timelineDates(from: late).contains(midnight))
    }

    func testSnapshotChangesDayWithoutCoursesAndStopsAtExpiry() throws {
        let data = Data("""
            {"v":2,"generatedAt":"2027-02-01T15:00:00","termStart":"2027-02-22","coveredThrough":"2027-02-14",
             "timezone":"Asia/Shanghai","sessions":[],"strings":{},"theme":{}}
            """.utf8)
        let snapshot = try ScheduleSnapshot.decode(data)
        let date = try XCTUnwrap(SchoolTime.parse("2027-02-01T15:00:00"))
        let dates = snapshot.timelineDates(from: date)
        XCTAssertEqual(dates.count, 15)
        XCTAssertEqual(dates[1], SchoolTime.parse("2027-02-02T00:00:00"))
        XCTAssertEqual(dates.last, SchoolTime.parse("2027-02-15T00:00:00"))
    }

    @MainActor
    func testNotificationsTruncateEarliest64AndUseShanghaiTime() throws {
        let start = try XCTUnwrap(SchoolTime.parse("2027-01-01T00:00:00"))
        let entries: [[String: Any]] = (1...70).reversed().map { hour in
            ["id": "\(hour)", "title": "课", "body": "测试",
             "at": start.addingTimeInterval(Double(hour * 3600)).ISO8601Format()]
        }
        let requests = try Notifications.scheduleRequests(entries, now: start)
        XCTAssertEqual(requests.count, 64)
        XCTAssertEqual(requests.last?.identifier, "64")
        // REV3-18: after the first reminder fires, the next one can be registered.
        let resumed = try Notifications.scheduleRequests(entries, now: start.addingTimeInterval(3600))
        XCTAssertEqual(resumed.count, 64)
        XCTAssertEqual(resumed.last?.identifier, "65")
        XCTAssertEqual(requests.first?.identifier, "1")
    }
}

@MainActor
private final class TestUI: HostUI {
    var calls: [String] = []
    var onReady: (() -> Void)?
    var capabilities: [String] = []
    var appAppearance: [String: Any] {
        ["colorScheme": "light", "reduceMotion": false,
         "safeArea": ["top": 0, "right": 0, "bottom": 0, "left": 0]]
    }

    func perform(_ operation: String, _ args: Arguments) async throws -> Any {
        if operation == "on" || operation == "back.handled" { throw HostFailure.unsupported(operation) }
        calls.append(operation)
        if operation == "ui.ready" { onReady?() }
        return null
    }

}


private struct InjectedExit: Error {}

private final class FixtureNotificationCenter {
    private let lock = NSLock()
    private var recorded: [String: UNNotificationRequest] = [:]
    private var retired = Set<String>()
    private var submissions: [String] = []
    private var onAdd: (() -> Void)?
    private var removal: (([String]) -> Void)?
    private var waiting: (UNNotificationRequest, (Error?) -> Void)?

    var requests: [UNNotificationRequest] { lock.withLock { Array(recorded.values) } }
    private var delivered: [String: UNNotificationRequest] = [:]
    var deliveredRequests: [UNNotificationRequest] { lock.withLock { Array(delivered.values) } }
    var removed: Set<String> { lock.withLock { retired } }
    var added: [String] { lock.withLock { submissions } }
    var delayedIdentifier: String? { lock.withLock { waiting?.0.identifier } }

    func delayNextAdd(_ started: @escaping () -> Void) { lock.withLock { onAdd = started } }
    func onRemove(_ callback: @escaping ([String]) -> Void) { lock.withLock { removal = callback } }

    func deliver(_ identifier: String) {
        lock.withLock { delivered[identifier] = recorded.removeValue(forKey: identifier) }
    }

    func completeDelayedAdd() {
        let completion = lock.withLock {
            let item = waiting
            if let item { recorded[item.0.identifier] = item.0 }
            waiting = nil
            return item?.1
        }
        completion?(nil)
    }

    var delivery: NotificationDeliveryCenter {
        NotificationDeliveryCenter(pending: { self.requests }, delivered: { self.deliveredRequests }, granted: { true },
            add: { request, complete in
                let started = self.lock.withLock {
                    self.submissions.append(request.identifier)
                    let callback = self.onAdd
                    self.onAdd = nil
                    if callback != nil { self.waiting = (request, complete) }
                    else { self.recorded[request.identifier] = request }
                    return callback
                }
                if let started { started() }
                else { complete(nil) }
            },
            remove: { ids in
                let callback = self.lock.withLock {
                    for id in ids {
                        self.recorded.removeValue(forKey: id)
                        self.delivered.removeValue(forKey: id)
                    }
                    self.retired.formUnion(ids)
                    return self.removal
                }
                callback?(ids)
            })
    }
}
