import Foundation
import XCTest
#if os(iOS)
import Security
#endif

final class Round3Tests: XCTestCase {
    func testSnapshotKeepsSyncedNewTermCoursesBeyondHolidayGap() throws {
        let data = Data("""
            {"v":2,"timezone":"Asia/Shanghai","generatedAt":"2027-01-22T12:00:00",
             "termStart":"2026-09-07","termBoundary":"2027-07-05","coveredThrough":"2027-01-24",
             "sessions":[
                {"start":"2027-01-22T13:30:00","end":"2027-01-22T14:15:00","title":"旧学期课程","place":"甲楼"},
                {"start":"2027-03-01T08:00:00","end":"2027-03-01T08:45:00","title":"新学期课程","place":"乙楼"}
             ],"strings":{},"theme":{}}
            """.utf8)
        let snapshot = try ScheduleSnapshot.decode(data)
        let holiday = try XCTUnwrap(SchoolTime.parse("2027-02-01T12:00:00"))
        let firstDay = try XCTUnwrap(SchoolTime.parse("2027-03-01T00:00:00"))
        let start = firstDay.addingTimeInterval(8 * 3600)
        let end = start.addingTimeInterval(45 * 60)
        let started = ContinuousClock.now
        let timeline = snapshot.timelineDates(from: holiday)
        print("A9-2 timeline: \(timeline.count) entries in \(started.duration(to: .now))")

        XCTAssertTrue(snapshot.isExpired(at: holiday))
        XCTAssertTrue(snapshot.today(at: holiday).isEmpty)
        XCTAssertEqual(snapshot.currentOrNext(at: holiday)?.title, "新学期课程")
        XCTAssertEqual(snapshot.today(at: start.addingTimeInterval(300)).map(\.title), ["新学期课程"])
        XCTAssertEqual(snapshot.currentOrNext(at: start.addingTimeInterval(300))?.title, "新学期课程")
        XCTAssertNil(snapshot.currentOrNext(at: end))
        XCTAssertEqual(Array(snapshot.nodes(after: holiday).prefix(2)), [start, end])
        for node in [firstDay, start, end] { XCTAssertTrue(timeline.contains(node)) }
    }

    func testSnapshotDoesNotClaimNoClassesPastCoverage() throws {
        let day = try XCTUnwrap(SchoolTime.parse("2027-03-15T00:00:00"))
        var json: [String: Any] = ["v": 2, "timezone": "Asia/Shanghai", "termStart": "2027-02-22",
                                   "generatedAt": "2027-03-01T12:00:00", "termBoundary": "2027-04-01",
                                   "sessions": [], "strings": [:], "theme": [:]]
        let legacy = try ScheduleSnapshot.decode(encodedJSON(json))
        XCTAssertTrue(legacy.isExpired(at: day))
        XCTAssertTrue(legacy.isExpired(at: day.addingTimeInterval(-1)))
        json["coveredThrough"] = "2027-03-22"
        let covered = try ScheduleSnapshot.decode(encodedJSON(json))
        XCTAssertFalse(covered.isExpired(at: day))
        XCTAssertTrue(covered.isExpired(at: try XCTUnwrap(SchoolTime.parse("2027-03-23T00:00:00"))))
        json["coveredThrough"] = "2027-04-30"
        let bounded = try ScheduleSnapshot.decode(encodedJSON(json))
        XCTAssertTrue(bounded.isExpired(at: try XCTUnwrap(SchoolTime.parse("2027-04-01T00:00:00"))))
        json["coveredThrough"] = NSNull()
        json["termBoundary"] = NSNull()
        let unknown = try ScheduleSnapshot.decode(encodedJSON(json))
        XCTAssertNil(unknown.expiresAt)
        XCTAssertTrue(unknown.isExpired(at: day))
        json["sessions"] = [["start": "2027-03-15T08:00:00", "end": "2027-03-15T09:00:00",
                             "title": "个人课程", "place": "甲楼"]]
        let personal = try ScheduleSnapshot.decode(encodedJSON(json))
        XCTAssertEqual(personal.currentOrNext(at: day)?.title, "个人课程")
        XCTAssertEqual(personal.today(at: day).map(\.title), ["个人课程"])
    }

    #if os(iOS)
    func testLockedWidgetRetriesButMissingSnapshotWaitsForPublish() {
        let now = Date(timeIntervalSince1970: 1234)
        let locked = SnapshotStore.load { throw KeychainFailure(status: errSecInteractionNotAllowed) }
        let missing = SnapshotStore.load { nil }
        XCTAssertEqual(locked.retry(at: now), now.addingTimeInterval(900))
        XCTAssertNil(missing.retry(at: now))
    }

    @MainActor
    func testNotificationDelegateConnectsBeforeViewLoads() {
        let center = UNUserNotificationCenter.current()
        let original = center.delegate
        defer { center.delegate = original }
        let controller = PhoneController()
        controller.connectNotifications()
        XCTAssertFalse(controller.isViewLoaded)
        XCTAssertTrue(center.delegate === controller.notifications)
    }

    @MainActor
    func testIOSCalendarExportAdvertisesFileSave() {
        let capabilities = PhoneController().capabilities
        XCTAssertTrue(capabilities.contains("file-save"))
        XCTAssertTrue(capabilities.contains("share"))
    }
    #endif
}

#if os(iOS)
import UIKit
import UserNotifications
@testable import SuperJLU
#endif

import WebKit

extension Round3Tests {
    @MainActor
    func testWebShellRecoversAfterTerminationAndMissingReady() async throws {
        let file = try IsolatedStorage()
        defer { file.remove() }
        try Data("<title>fixture</title><main>启动错误夹具</main>".utf8).write(to: file.root.appendingPathComponent("index.html"))
        let host = AppleHost(platform: "test", store: DiskStore(root: file.root, keys: file.keys))
        let shell = WebShell(bridge: host, directory: file.root, elapsed: { 0 }, readyTimeout: .milliseconds(80))
        let firstReveal = expectation(description: "finished page is revealed without ready")
        shell.placeholderChanged = { if !$0 { firstReveal.fulfill() } }
        await fulfillment(of: [firstReveal], timeout: 20)
        XCTAssertEqual(shell.web.title, "fixture")

        let rebuild = expectation(description: "cover then freshly loaded page")
        rebuild.expectedFulfillmentCount = 2
        var changes: [Bool] = []
        shell.placeholderChanged = { changes.append($0); rebuild.fulfill() }
        #if os(macOS)
        let webPID = try XCTUnwrap(shell.web.value(forKey: "_webProcessIdentifier") as? Int32)
        XCTAssertGreaterThan(webPID, 0)
        guard webPID > 0 else { return }
        XCTAssertEqual(kill(webPID, SIGKILL), 0)
        #else
        shell.webViewWebContentProcessDidTerminate(shell.web)
        #endif
        await fulfillment(of: [rebuild], timeout: 20)
        XCTAssertEqual(changes, [true, false])
        XCTAssertEqual(shell.web.title, "fixture")
        shell.placeholderChanged = nil
    }

    @MainActor
    func testWebShellStopsWaitingOnUIFailed() async throws {
        let file = try IsolatedStorage()
        defer { file.remove() }
        try Data("<title>fixture</title>".utf8).write(to: file.root.appendingPathComponent("index.html"))
        let host = AppleHost(platform: "test", store: DiskStore(root: file.root, keys: file.keys))
        let shell = WebShell(bridge: host, directory: file.root, elapsed: { 0 })
        var covering = true
        var error: String?
        shell.placeholderChanged = { covering = $0 }
        shell.failureChanged = { error = $0 }
        shell.failed("启动错误夹具")
        XCTAssertFalse(covering)
        XCTAssertEqual(error, "启动错误夹具")
    }

    @MainActor
    func testUIFailedRPCRevealsWebErrorPage() async throws {
        let file = try IsolatedStorage()
        defer { file.remove() }
        try Data("<title>fixture</title><main>重新启动</main>".utf8).write(to: file.root.appendingPathComponent("index.html"))
        let host = AppleHost(platform: "test", store: DiskStore(root: file.root, keys: file.keys))
        let shell = WebShell(bridge: host, directory: file.root, elapsed: { 0 })
        let revealed = expectation(description: "front-end failure page was revealed")
        shell.placeholderChanged = { if !$0 { revealed.fulfill() } }
        shell.failureChanged = { XCTAssertNil($0, "The native error must not cover the rendered page") }
        let loaded = expectation(for: NSPredicate { _, _ in shell.web.title == "fixture" }, evaluatedWith: nil)
        await fulfillment(of: [loaded], timeout: 20)
        let reply = try await shell.web.callAsyncJavaScript("""
            return await window.webkit.messageHandlers.superjlu.postMessage({id: 1, op: "ui.failed", args: ["init", "internal"]});
            """, arguments: [:], in: nil, contentWorld: .page) as? [String: Any]
        XCTAssertEqual(reply?["ok"] as? Bool, true)
        await fulfillment(of: [revealed], timeout: 10)
        let retry = expectation(description: "location.reload starts a new page with its own launch cover")
        shell.placeholderChanged = { if $0 { retry.fulfill() } }
        _ = try await shell.web.evaluateJavaScript("location.reload()")
        await fulfillment(of: [retry], timeout: 10)
    }

    @MainActor
    func testOtherInstanceCommitReachesWebViewAsStoreChanged() async throws {
        let file = try IsolatedStorage()
        defer { file.remove() }
        try Data("<title>fixture</title>".utf8).write(to: file.root.appendingPathComponent("index.html"))
        let host = AppleHost(platform: "test", store: DiskStore(root: file.root, keys: file.keys))
        let writer = DiskStore(root: file.root, keys: file.keys)
        let shell = WebShell(bridge: host, directory: file.root, elapsed: { 0 })
        let loaded = expectation(for: NSPredicate { _, _ in shell.web.title == "fixture" }, evaluatedWith: nil)
        await fulfillment(of: [loaded], timeout: 20)
        _ = try await shell.web.callAsyncJavaScript("""
            window.addEventListener("superjlu:host-event", e => {
                if (e.detail.type === "storeChanged") document.title = e.detail.names.join();
            });
            """, arguments: [:], in: nil, contentWorld: .page)
        _ = try await host.call("store.get", ["core_state"])
        shell.ready()
        try await writer.set("core_state", "external", encrypted: true)
        let changed = expectation(for: NSPredicate { _, _ in shell.web.title == "core_state" }, evaluatedWith: nil)
        await fulfillment(of: [changed], timeout: 20)
    }

    @MainActor
    func testAtomicReplacementAndDirectoryMoveWithoutDarwinNotification() async throws {
        let file = try IsolatedStorage()
        defer { file.remove() }
        let disk = DiskStore(root: file.root, keys: file.keys)
        let url = file.root.appendingPathComponent("store/core_state.enc")
        let key = Data(0..<32)
        try file.keys.add(key)
        try privateDirectory(url.deletingLastPathComponent())
        try JLUT1.seal(encodedJSON("previous"), name: "core_state", key: key).write(to: url)
        let host = AppleHost(platform: "test", store: disk)
        _ = try await host.call("store.getVersioned", ["core_state"])
        for directoryMove in [false, true] {
            let changed = expectation(description: directoryMove ? "Store directory moved" : "Record replaced")
            host.event = { payload in
                if payload["names"] as? [String] == ["core_state"] { changed.fulfill() }
            }
            if directoryMove {
                try FileManager.default.moveItem(at: url.deletingLastPathComponent(),
                                                 to: file.root.appendingPathComponent("moved"))
            } else {
                try Data(contentsOf: url).write(to: url, options: .atomic)
            }
            await fulfillment(of: [changed], timeout: 10)
        }
    }

    @MainActor
    func testResetFromNativeReadSurvivesReopenAndInfoBeforeCoreListener() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let original = DiskStore(root: fixture.root, keys: fixture.keys)
        try await original.set("notification-plan", [], encrypted: true)
        try Data("damaged".utf8).write(to: fixture.root.appendingPathComponent("store/notification-plan.enc"))
        _ = try await original.get("notification-plan", encrypted: true)

        let reopened = DiskStore(root: fixture.root, keys: fixture.keys)
        let host = AppleHost(platform: "test", store: reopened)
        var events: [String] = []
        host.event = { if let reason = $0["reason"] as? String { events.append(reason) } }
        _ = try await host.call("info", [])
        XCTAssertTrue(events.isEmpty)
        _ = try await host.call("store.getVersioned", ["core_state"])
        XCTAssertEqual(events, ["corrupt"])
        let pending = try await reopened.pendingReset()
        XCTAssertNotNil(pending)
        _ = try await host.call("store.set", ["core_state", ["storageReset": ["reason": "corrupt"]]])
        let acknowledged = try await reopened.pendingReset()
        XCTAssertNil(acknowledged)
    }

    func testBundlePolicyAllowsNoticeFramesAndDisallowsBlobFrames() {
        XCTAssertTrue(BundleScheme.policy.contains("frame-src about:;"))
        XCTAssertTrue(BundleScheme.policy.contains("img-src 'self' blob: data:"))
        XCTAssertFalse(WebShell.allowsSubframe(URL(string: "blob:superjlu-app://bundle/fixture")))
        XCTAssertTrue(WebShell.allowsSubframe(URL(string: "about:srcdoc")))
    }
}

#if os(iOS)
extension Round3Tests {
    func testPrivacyManifestsAreInAppAndWidget() throws {
        for bundle in [Bundle.main.bundleURL, Bundle.main.bundleURL.appendingPathComponent("PlugIns/SuperJLUWidget.appex")] {
            let data = try Data(contentsOf: bundle.appendingPathComponent("PrivacyInfo.xcprivacy"))
            let manifest = try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
            XCTAssertEqual(manifest["NSPrivacyTracking"] as? Bool, false)
            XCTAssertEqual(manifest["NSPrivacyCollectedDataTypes"] as? [String], [])
            let reasons = try XCTUnwrap(manifest["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
            XCTAssertTrue(reasons.contains {
                $0["NSPrivacyAccessedAPIType"] as? String == "NSPrivacyAccessedAPICategorySystemBootTime" &&
                    $0["NSPrivacyAccessedAPITypeReasons"] as? [String] == ["35F9.1"]
            })
            if bundle.pathExtension == "app" {
                XCTAssertTrue(reasons.contains {
                    $0["NSPrivacyAccessedAPIType"] as? String == "NSPrivacyAccessedAPICategoryFileTimestamp" &&
                        $0["NSPrivacyAccessedAPITypeReasons"] as? [String] == ["C617.1"]
                })
            }
        }
    }
}
#endif

extension Round3Tests {
    @MainActor
    func testNotificationCoverageReportsRegisteredBatch() throws {
        let now = try XCTUnwrap(SchoolTime.parse("2027-03-01T00:00:00"))
        let entries = (1...70).map { minute -> [String: Any] in
            let time = String(format: "2027-03-01T08:%02d:00", (minute - 1) % 60)
            return ["id": String(minute), "at": minute <= 60 ? time : "2027-03-02T08:00:00",
                    "title": "Fixture", "body": ""]
        }
        let requests = try Notifications.scheduleRequests(entries, now: now, limit: .max)
        let batch = Array(requests.prefix(64))
        let result = Notifications.coverage(batch, total: requests.count)
        XCTAssertEqual(result["scheduled"] as? Int, 64)
        XCTAssertEqual(result["remaining"] as? Int, 6)
        XCTAssertEqual(result["coveredThrough"] as? String, "2027-03-02T08:00:00")
    }

    @MainActor
    func testRefillRepairsTimeAndContentOfExistingReminderIDs() throws {
        let now = try XCTUnwrap(SchoolTime.parse("2027-03-01T00:00:00"))
        let previous: [[String: Any]] = [
            ["id": "time", "at": "2027-03-01T07:50:00", "title": "微积分", "body": "甲楼"],
            ["id": "content", "at": "2027-03-01T09:55:00", "title": "实验", "body": "甲楼"],
            ["id": "unchanged", "at": "2027-03-01T11:55:00", "title": "物理", "body": "乙楼"],
        ]
        var current = previous
        current[0]["at"] = "2027-03-01T07:55:00"
        current[1]["body"] = "丙楼"
        let pending = try Notifications.scheduleRequests(previous, now: now)
        let desired = try Notifications.scheduleRequests(current, now: now)
        XCTAssertEqual(Notifications.missingRequests(desired, pending: pending).map(\.identifier),
                       desired.prefix(2).map(\.identifier))
    }

    #if os(iOS)
    @MainActor
    func testBackgroundRefreshSchedulesSuccessorEvenWhenCancelled() async throws {
        let file = try IsolatedStorage()
        defer { file.remove() }
        let notices = Notifications(store: DiskStore(root: file.root, keys: file.keys), test: true)
        var handler: Notifications.BackgroundRefreshHandler?
        var scheduled: Date?
        var result: Bool?
        notices.registerBackgroundRefresh({ id, callback in
            XCTAssertEqual(id, Notifications.refreshID)
            handler = callback
        }, arrange: { needed, date in
            XCTAssertTrue(needed)
            scheduled = date
        })
        let before = Date.now
        let callback = try XCTUnwrap(handler)
        let wake = callback { result = $0 }
        wake.cancel()
        await wake.value
        XCTAssertEqual(result, false)
        let next = try XCTUnwrap(scheduled)
        XCTAssertGreaterThanOrEqual(next, before.addingTimeInterval(15 * 60))
        XCTAssertLessThanOrEqual(next, Date.now.addingTimeInterval(15 * 60))
    }
    #endif
}

#if os(macOS)
import AppKit

extension Round3Tests {
    @MainActor
    func testSensitiveClipboardCleanupRespectsNewWrites() throws {
        let board = NSPasteboard.withUniqueName()
        let clipboard = DesktopClipboard(board)
        try clipboard.write("temporary", sensitive: true, seconds: 60)
        clipboard.clearSensitive()
        XCTAssertNil(board.string(forType: .string))
        try clipboard.write("temporary", sensitive: true, seconds: 60)
        board.clearContents()
        board.setString("later", forType: .string)
        clipboard.clearSensitive()
        XCTAssertEqual(board.string(forType: .string), "later")
    }

    func testFinderLegacyDiscoveryAndSingleKeyRead() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let home = fixture.root
        let legacyRoot = home.appendingPathComponent("Library/Application Support/jlu-toolkit")
        try privateDirectory(legacyRoot)
        XCTAssertEqual(LegacyStore.locate(home: home, environment: [:]).path, legacyRoot.path)
        let key = Data(0..<32)
        for file in ["credentials", "official_gpa"] {
            try JLUT1.seal(Data("{}".utf8), name: file, key: key).write(to: legacyRoot.appendingPathComponent(file + ".enc"))
        }
        var reads = 0
        let store = LegacyStore(root: legacyRoot) {
            reads += 1
            return Data(key.base64EncodedString().utf8)
        }
        async let credentials = store.read("credentials.enc")
        async let grades = store.read("official_gpa.enc")
        let values = try await (credentials as? String, grades as? String)
        XCTAssertEqual(values.0, "e30=")
        XCTAssertEqual(values.1, "e30=")
        XCTAssertEqual(reads, 1)
    }
}
#endif

extension Round3Tests {
    func testOversizedPNGReturnsIOBeforeDecoding() throws {
        // A valid 2049 × 2049 grayscale PNG compressed from an all-zero frame.
        let png = """
        iVBORw0KGgoAAAANSUhEUgAACAEAAAgBAQAAAAC+QlYGAAACFklEQVR4nO3BAQEAAACCIP+vbkhAAQAAAAAAAAAAAAAAAAAAAAAA
        AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
        AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
        AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
        AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
        AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
        AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
        AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC8GxF6AAHomz2hAAAAAElFTkSuQmCC
        """.replacingOccurrences(of: "\n", with: "")
        XCTAssertThrowsError(try GrayImage.decode(png, mask: true)) {
            XCTAssertEqual(($0 as? HostFailure)?.code, "io")
        }
    }
}

#if os(macOS)
extension Round3Tests {
    @MainActor
    func testRealCorePersistsResetAcrossRestartsUntilDismissed() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let previous = DiskStore(root: fixture.root, keys: fixture.keys)
        try await previous.set("notification-plan", [], encrypted: true)
        try Data("damaged".utf8).write(to: fixture.root.appendingPathComponent("store/notification-plan.enc"))
        _ = try await previous.get("notification-plan", encrypted: true)

        let script = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "core.iife", withExtension: "js"))
        for dismiss in [false, true] {
            let disk = DiskStore(root: fixture.root, keys: fixture.keys)
            let host = AppleHost(platform: "headless", store: disk,
                                 legacyRoot: fixture.root.appendingPathComponent("legacy"), legacyKeys: fixture.keys)
            let runtime = try CoreRuntime(script: script, host: host)
            let reason = try await runtime.run("await core.init(); return core.state.get().storageReset?.reason;").toString()
            XCTAssertEqual(reason, "corrupt")
            let pending = try await disk.pendingReset()
            XCTAssertNil(pending)
            if dismiss {
                _ = try await runtime.run("await core.notices.dismissStorageReset();")
                let archive = try await disk.get("core_state", encrypted: true) as? [String: Any]
                XCTAssertNil(archive?["storageReset"])
            }
        }
    }

    @MainActor
    func testV1PythonKeychainMigrationThroughRealCore() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let root = fixture.root.appendingPathComponent("legacy")
        var legacyKeys = fixture.keys
        legacyKeys.service = "jlu-toolkit"
        try legacyKeys.add(Data(Data(0..<32).base64EncodedString().utf8))
        let bundle = Bundle(for: Self.self)
        let vector = try XCTUnwrap(bundle.url(forResource: "legacy-migration", withExtension: "json", subdirectory: "vectors"))
        let files = try JSONDecoder().decode([String: Data].self, from: Data(contentsOf: vector))
        for (name, data) in files {
            let path = root.appendingPathComponent(name)
            try privateDirectory(path.deletingLastPathComponent())
            try data.write(to: path)
        }
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        let host = AppleHost(platform: "headless", store: disk,
                             legacyRoot: root, legacyKeys: legacyKeys)
        let script = try XCTUnwrap(bundle.url(forResource: "core.iife", withExtension: "js"))
        let runtime = try CoreRuntime(script: script, host: host)
        let result = try await runtime.run("""
            await core.init();
            const state = core.state.get();
            return { ready: state.ready, account: state.savedAccounts[0] };
            """).toDictionary()
        XCTAssertEqual(result?["ready"] as? Bool, true)
        XCTAssertEqual(result?["account"] as? String, "legacyfixture")
        let archive = try await disk.get("core_state", encrypted: true) as? [String: Any]
        let active = archive?["active"] as? [String: Any]
        let gpa = active?["officialGpa"] as? [String: Any]
        XCTAssertEqual(gpa?["source"] as? String, "fixture")
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("credentials.enc")), files["credentials.enc"])
    }
}
#endif

#if os(macOS)
extension Round3Tests {
    @MainActor
    func testStatusRefreshesOnWakeClockAndDayChanges() {
        let clock = NotificationCenter()
        let workspace = NotificationCenter()
        let observer = StatusRefreshObserver()
        DesktopClockEvents.observe(observer, action: #selector(StatusRefreshObserver.refresh(_:)),
                                   clock: clock, workspace: workspace)
        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        clock.post(name: .NSSystemClockDidChange, object: nil)
        clock.post(name: .NSCalendarDayChanged, object: nil)
        XCTAssertEqual(observer.received, [NSWorkspace.didWakeNotification, .NSSystemClockDidChange, .NSCalendarDayChanged])
    }
}

private final class StatusRefreshObserver: NSObject {
    private(set) var received: [Notification.Name] = []

    @objc func refresh(_ notification: Notification) { received.append(notification.name) }
}
#endif
