import CryptoKit
import Foundation
import Security
import XCTest

final class StorageTests: XCTestCase {
    struct Vector: Codable {
        let name: String
        let key: Data
        let nonce: Data
        let plain: Data
        var record: Data
    }

    func testPythonVectorsBothDirections() throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "jlut1", withExtension: "json", subdirectory: "vectors"))
        let vectors = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: url))
        let generated = try vectors.map { vector in
            XCTAssertEqual(try JLUT1.open(vector.record, name: vector.name, key: vector.key), vector.plain)
            var output = vector
            output.record = try JLUT1.seal(vector.plain, name: vector.name, key: vector.key,
                                          nonce: AES.GCM.Nonce(data: vector.nonce))
            XCTAssertEqual(output.record, vector.record)
            XCTAssertThrowsError(try JLUT1.open(output.record, name: vector.name + "-wrong", key: vector.key))
            return output
        }
        if let path = ProcessInfo.processInfo.environment["SUPERJLU_SWIFT_VECTORS"] {
            try JSONEncoder().encode(generated).write(to: URL(fileURLWithPath: path), options: .atomic)
        }
    }

    func testJLUT1RoundTripAndMutation() throws {
        let key = Data(0..<32)
        var input = Data()
        for index in 0..<256 {
            input.append(UInt8(index))
            let sealed = try JLUT1.seal(input, name: "fuzz", key: key)
            XCTAssertEqual(try JLUT1.open(sealed, name: "fuzz", key: key), input)
            var changed = sealed
            changed[5 + index % (changed.count - 5)] ^= 0x80
            XCTAssertThrowsError(try JLUT1.open(changed, name: "fuzz", key: key))
        }
    }

    func testGenerationWatermarkRoundTripsAndRejectsCorruption() throws {
        for generation in [0, 1, 42, 65_536, 2_097_151] {
            let data = GenerationWatermark.encode(generation)
            XCTAssertEqual(try GenerationWatermark.decode(data), generation)
            for offset in data.indices {
                var corrupt = data
                corrupt[offset] ^= 1
                XCTAssertThrowsError(try GenerationWatermark.decode(corrupt))
            }
            XCTAssertThrowsError(try GenerationWatermark.decode(Data(data.dropLast())))
        }
    }

    func testKeychainAndEncryptedDisk() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        #if os(macOS)
        var keys = fixture.keys
        keys.trustedExecutables = [URL(fileURLWithPath: CommandLine.arguments[0])]
        #else
        let keys = fixture.keys
        #endif
        XCTAssertNil(try keys.read())
        let key = try keys.storageKey(create: true)
        XCTAssertEqual(key.count, 32)
        XCTAssertFalse(try keys.add(Data(repeating: 0, count: 32)))
        XCTAssertEqual(try keys.read(), key)
        #if os(iOS)
        try fixture.assertItem(account: keys.account, shared: false)
        #endif
        let disk = DiskStore(root: fixture.root, keys: keys)
        let first = try await disk.get("sample", encrypted: true)
        XCTAssertTrue(first is NSNull)
        try await disk.set("sample", ["课程": "微积分"], encrypted: true)
        let encrypted = try Data(contentsOf: fixture.root.appendingPathComponent("store/sample.enc"))
        XCTAssertNil(encrypted.range(of: Data("微积分".utf8)))
        let result = try await disk.get("sample", encrypted: true) as? [String: String]
        XCTAssertEqual(result, ["课程": "微积分"])
        try await disk.delete("sample")
        try await disk.delete("sample")
        let records = try await disk.list()
        XCTAssertEqual(records, [])
    }

    func testVersionHeaderIsAuthenticated() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        let url = fixture.root.appendingPathComponent("store/record.enc")
        for offset in 0..<13 {
            try await disk.set("record", "fixture", encrypted: true)
            var record = try Data(contentsOf: url)
            record[offset] ^= 1
            try record.write(to: url, options: .atomic)
            let result = try await disk.getVersioned("record")
            XCTAssertTrue(result["value"] is NSNull, "Header byte \(offset)")
            let reset = try await disk.pendingReset()?.reason
            XCTAssertEqual(reset, .corrupt)
        }
    }

    func testQuarantineInvalidatesARevisionAlreadyReadByAnotherProcess() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        try await disk.set("record", "fixture", encrypted: true)
        try await disk.set("sibling", "fixture", encrypted: true)
        let absent = try await disk.getVersioned("absent")
        let url = fixture.root.appendingPathComponent("store/record.enc")
        var data = try Data(contentsOf: url)
        data[0] ^= 1
        try data.write(to: url, options: .atomic)
        let reopened = DiskStore(root: fixture.root, keys: fixture.keys)
        let stale = try await reopened.compareAndSet("record", 1, "stale")
        XCTAssertNil(stale)
        let quarantined = try await disk.getVersioned("record")
        XCTAssertTrue(quarantined["value"] is NSNull)
        let revision = try XCTUnwrap(quarantined["rev"] as? Int)
        XCTAssertGreaterThan(revision, 1)
        let sibling = try await reopened.compareAndSet("sibling", 1, "stale")
        XCTAssertNil(sibling)
        let missing = try await reopened.compareAndSet("absent", XCTUnwrap(absent["rev"] as? Int), "stale")
        XCTAssertNil(missing)
        let saved = try await disk.compareAndSet("record", revision, "fresh")
        XCTAssertEqual(saved, revision + 1)
    }

    func testQuarantineExpiresAndForgetClearsItWithoutChangingCASGeneration() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        try await disk.set("core_state", ["saved": true], encrypted: true)
        let expired = fixture.root.appendingPathComponent("quarantine-1-corrupt-old")
        try privateDirectory(expired)
        let time = Int(Date.now.timeIntervalSince1970)
        let recent = fixture.root.appendingPathComponent("quarantine-\(time)-corrupt-new")
        try privateDirectory(recent)
        try await disk.expireQuarantine()
        XCTAssertFalse(FileManager.default.fileExists(atPath: expired.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: recent.path))
        let revision = try await disk.compareAndSet("core_state", 1, ["forgotten": ["offline-fixture"]])
        XCTAssertEqual(revision, 2)
        XCTAssertFalse(FileManager.default.fileExists(atPath: recent.path))
    }

    func testIsolationReplaysRealIntentBeforeAndAfterMovingTheArchive() async throws {
        struct InjectedExit: Error {}
        #if os(iOS)
        let snapshotStage = "snapshot-delete"
        #else
        let snapshotStage = "snapshot-invalidated"
        #endif
        for stage in ["intent", snapshotStage, "snapshot", "isolation", "notifications"] {
            let fixture = try IsolatedStorage()
            defer { fixture.remove() }
            let first = DiskStore(root: fixture.root, keys: fixture.keys, cleanupStep: {
                if $0 == stage { throw InjectedExit() }
            })
            try await first.set("core_state", "old", encrypted: true)
            _ = try await first.publishSnapshot(["v": 2, "timezone": "Asia/Shanghai", "sessions": [],
                                                  "strings": [:], "theme": [:]], basis: 1)
            let active = first.directory.appendingPathComponent("core_state.enc")
            var ciphertext = try Data(contentsOf: active)
            ciphertext[ciphertext.count - 1] ^= 1
            try ciphertext.write(to: active, options: .atomic)
            do {
                _ = try await first.getVersioned("core_state")
                XCTFail("Missed isolation crash point: \(stage)")
            } catch is InjectedExit {}
            let reopened = DiskStore(root: fixture.root, keys: fixture.keys)
            let result = try await reopened.getVersioned("core_state")
            XCTAssertTrue(result["value"] is NSNull, stage)
            XCTAssertEqual(result["rev"] as? Int, 1 << 32, stage)
            #if os(iOS)
            await reopened.maintainSnapshot()
            #endif
            XCTAssertNil(reopened.snapshots.read(), stage)
            let notice = try await reopened.pendingReset()
            XCTAssertEqual(notice?.reason, .corrupt, stage)
            let target = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: fixture.root, includingPropertiesForKeys: nil)
                .first { $0.lastPathComponent.hasPrefix("quarantine-") })
            XCTAssertEqual(try Data(contentsOf: target.appendingPathComponent("core_state.enc")), ciphertext)
        }
    }

    func testInterruptedDirectoryIsolationFinishesOnReopen() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let first = DiskStore(root: fixture.root, keys: fixture.keys)
        try await first.set("core_state", "saved", encrypted: true)
        let active = fixture.root.appendingPathComponent("store/core_state.enc")
        let ciphertext = try Data(contentsOf: active)
        let target = "quarantine-1-corrupt-interrupted"
        let state: [String: Any] = ["generation": 1, "pending": ["generation": 1, "reason": "corrupt"], "movingTo": target]
        try encodedJSON(state).write(to: fixture.root.appendingPathComponent("store-state.json"), options: .atomic)

        let reopened = DiskStore(root: fixture.root, keys: fixture.keys)
        let result = try await reopened.getVersioned("core_state")
        XCTAssertTrue(result["value"] is NSNull)
        let pending = try await reopened.pendingReset()
        XCTAssertEqual(pending?.reason, .corrupt)
        let isolated = fixture.root.appendingPathComponent(target).appendingPathComponent("core_state.enc")
        XCTAssertEqual(try Data(contentsOf: isolated), ciphertext)
        let stale = try await reopened.compareAndSet("core_state", 1, "stale")
        XCTAssertNil(stale)
    }

    func testKeychainRetriesOnlyTemporaryFailuresAndUnconfirmedAbsence() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        for (status, expected) in [(errSecUserCanceled, 1), (errSecAuthFailed, 1),
                                   (errSecNoSuchKeychain, 1), (errSecNotAvailable, 3)] {
            var attempts = 0
            do {
                let _: Data? = try await disk.retryKeychain {
                    attempts += 1
                    throw KeychainFailure(status: status)
                }
                XCTFail("Expected a Keychain error")
            } catch let error as KeychainFailure {
                XCTAssertEqual(error.status, status)
                XCTAssertEqual(attempts, expected)
            }
        }
        var attempts = 0
        let key = try await disk.retryKeychain(while: { $0 == nil }) { () throws -> Data? in
            attempts += 1
            return attempts < 3 ? nil : Data(0..<32)
        }
        XCTAssertEqual(key, Data(0..<32))
        XCTAssertEqual(attempts, 3)
    }

    #if os(macOS)
    func testLockedArchiveKeychainPreservesCiphertext() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        try await disk.set("core_state", "saved", encrypted: true)
        let url = fixture.root.appendingPathComponent("store/core_state.enc")
        let ciphertext = try Data(contentsOf: url)
        var interactionAllowed: DarwinBoolean = true
        XCTAssertEqual(SecKeychainGetUserInteractionAllowed(&interactionAllowed), errSecSuccess)
        defer { XCTAssertEqual(SecKeychainSetUserInteractionAllowed(interactionAllowed.boolValue), errSecSuccess) }
        XCTAssertEqual(SecKeychainSetUserInteractionAllowed(false), errSecSuccess)
        XCTAssertEqual(SecKeychainLock(try XCTUnwrap(fixture.keys.keychain)), errSecSuccess)

        let host = await AppleHost(platform: "headless", store: disk)
        let reply = await host.reply(["id": 1, "op": "store.getVersioned", "args": ["core_state"]])
        let error = reply["error"] as? [String: String]
        XCTAssertEqual(error?["code"], "crypto")
        XCTAssertEqual(try Data(contentsOf: url), ciphertext)
        let pending = try await disk.pendingReset()
        XCTAssertNil(pending)
        let desktop = await AppleHost(platform: "macos", store: disk)
        let denied = await desktop.reply(["id": 2, "op": "store.getVersioned", "args": ["core_state"]])
        let failure = try XCTUnwrap(denied["error"] as? [String: String])
        XCTAssertEqual(failure["code"], "crypto")
        XCTAssertTrue(failure["message"]?.contains("允许访问钥匙串") == true, "\(failure)")
        try fixture.unlock()
        try await disk.requestKeychainAccess()
        let reopened = try await disk.get("core_state", encrypted: true)
        XCTAssertEqual(reopened as? String, "saved")
        XCTAssertEqual(try Data(contentsOf: url), ciphertext)
    }

    func testUnboundLegacyArchiveWithUnverifiedKeyIsPreserved() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let keychain = try XCTUnwrap(fixture.keys.keychain)
        let candidate = fixture.keys
        try candidate.add(Data(repeating: 42, count: 32))
        let directory = fixture.root.appendingPathComponent("store")
        try privateDirectory(directory)
        let url = directory.appendingPathComponent("core_state.enc")
        let ciphertext = try JLUT1.seal(Data("true".utf8), name: "core_state", key: Data(0..<32))
        try ciphertext.write(to: url)
        let implicit = Keychain(service: candidate.service, userKeychains: { [keychain] })
        let disk = DiskStore(root: fixture.root, keys: implicit)
        do {
            _ = try await disk.getVersioned("core_state")
            XCTFail("The archive key could not be verified")
        } catch let error as HostFailure {
            XCTAssertEqual(error.code, "crypto")
        }
        XCTAssertEqual(try Data(contentsOf: url), ciphertext)
        let pending = try await disk.pendingReset()
        XCTAssertNil(pending)
    }

    func testRemovingArchiveKeychainFromSearchListKeepsExistingRecord() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let unrelated = try IsolatedStorage()
        defer { unrelated.remove() }
        let keychain = try XCTUnwrap(fixture.keys.keychain)
        let other = try XCTUnwrap(unrelated.keys.keychain)
        let first = DiskStore(root: fixture.root, keys: Keychain(service: fixture.keys.service, userKeychains: { [keychain] }))
        try await first.set("record", "still here", encrypted: true)
        let reopened = DiskStore(root: fixture.root, keys: Keychain(service: fixture.keys.service, userKeychains: { [other] }))
        let value = try await reopened.get("record", encrypted: true) as? String
        XCTAssertEqual(value, "still here")
    }

    func testMatchingKeychainPathCannotHideAValidCopy() async throws {
        for wrongKey in [false, true] {
            let archive = try IsolatedStorage()
            defer { archive.remove() }
            let copy = try IsolatedStorage()
            defer { copy.remove() }
            let original = try XCTUnwrap(archive.keys.keychain)
            let duplicate = try XCTUnwrap(copy.keys.keychain)
            let service = archive.keys.service
            let keys = Keychain(service: service, userKeychains: { [original, duplicate] })
            let first = DiskStore(root: archive.root, keys: keys)
            try await first.set("core_state", "keep", encrypted: true)
            let binding = archive.root.appendingPathComponent("store-keychain")
            let recorded = try XCTUnwrap(decodedJSON(Data(contentsOf: binding)) as? [String: String])
            let id = try XCTUnwrap(recorded["id"].flatMap(UUID.init(uuidString:)))
            let copyKeys = Keychain(service: service, keychain: duplicate)
            try copyKeys.archiveMarker(id).add(Data())
            try copyKeys.add(XCTUnwrap(archive.keys.read()))
            try archive.removeStorageKey()
            if wrongKey { try archive.keys.add(Data(repeating: 42, count: 32)) }

            let reopened = DiskStore(root: archive.root, keys: keys)
            let value = try await reopened.getVersioned("core_state")
            XCTAssertEqual(value["value"] as? String, "keep")
            XCTAssertEqual(value["rev"] as? Int, 1)
            let updated = try XCTUnwrap(decodedJSON(Data(contentsOf: binding)) as? [String: String])
            XCTAssertEqual(updated["path"], try copyKeys.path())
            let reset = try await reopened.pendingReset()
            XCTAssertNil(reset)
        }
    }

    func testArchiveRebindsAfterKeychainRelocation() async throws {
        let archive = try IsolatedStorage()
        defer { archive.remove() }
        let migrated = try IsolatedStorage()
        defer { migrated.remove() }
        let unrelated = try IsolatedStorage()
        defer { unrelated.remove() }
        let original = try XCTUnwrap(archive.keys.keychain)
        let wrong = try XCTUnwrap(unrelated.keys.keychain)
        let correct = try XCTUnwrap(migrated.keys.keychain)
        let service = archive.keys.service
        let first = DiskStore(root: archive.root, keys: Keychain(service: service, userKeychains: { [original] }))
        try await first.set("core_state", "before migration", encrypted: true)
        let key = try XCTUnwrap(archive.keys.read())
        let binding = archive.root.appendingPathComponent("store-keychain")
        let oldPath = try archive.keys.path()
        // Simulate an archive carried over from the path-only release.
        try Data(oldPath.utf8).write(to: binding, options: .atomic)
        XCTAssertEqual(SecKeychainDelete(original), errSecSuccess)
        try Keychain(service: service, keychain: wrong).add(Data(repeating: 42, count: 32))
        try Keychain(service: service, keychain: correct).add(key)
        let reopened = DiskStore(root: archive.root, keys: Keychain(service: service, userKeychains: { [wrong, correct] }))
        let started = ContinuousClock.now
        let value = try await reopened.getVersioned("core_state")
        print("R6P-1 relocated archive read: \(started.duration(to: .now))")
        XCTAssertEqual(value["value"] as? String, "before migration")
        XCTAssertEqual(value["rev"] as? Int, 1)
        let updated = try JSONSerialization.jsonObject(with: Data(contentsOf: binding)) as? [String: String]
        XCTAssertEqual(updated?["path"], try migrated.keys.path())
        let removedFromSearch = DiskStore(root: archive.root, keys: Keychain(service: service, userKeychains: { [wrong] }))
        let recovered = try await removedFromSearch.get("core_state", encrypted: true)
        XCTAssertEqual(recovered as? String, "before migration")

        let id = try XCTUnwrap(updated?["id"].flatMap(UUID.init(uuidString:)))
        try unrelated.keys.archiveMarker(id).add(Data())
        try encodedJSON(["path": oldPath, "id": id.uuidString]).write(to: binding, options: .atomic)
        let movedAgain = DiskStore(root: archive.root, keys: Keychain(service: service, userKeychains: { [wrong, correct] }))
        let moved = try await movedAgain.get("core_state", encrypted: true)
        XCTAssertEqual(moved as? String, "before migration")
        let rebound = try JSONSerialization.jsonObject(with: Data(contentsOf: binding)) as? [String: String]
        XCTAssertEqual(rebound?["id"], id.uuidString)
        XCTAssertEqual(rebound?["path"], try migrated.keys.path())
    }

    func testStandaloneCLIAndMCPInIsolatedStorage() throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let marker = UUID()
        try fixture.keys.archiveMarker(marker).add(Data())
        let products = Bundle(for: Self.self).bundleURL.deletingLastPathComponent()
        let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        process.arguments = [source.appendingPathComponent("test-cli.py").path,
                             products.appendingPathComponent("SuperJLU.app").path,
                             fixture.root.path, try fixture.keys.path(), marker.uuidString]
        let output = Pipe()
        process.standardOutput = output
        process.standardError = output
        try process.run()
        let transcript = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        print(transcript)
        XCTAssertEqual(process.terminationStatus, 0, transcript)
    }

    func testLegacyPlainAndEncryptedFilesAndSymlinks() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let root = fixture.root.appendingPathComponent("legacy")
        let legacy = LegacyStore(root: root, keys: fixture.keys)
        let encrypted = root.appendingPathComponent("data/session.enc")
        try privateDirectory(encrypted.deletingLastPathComponent())
        let raw = Data("{\"fixture\":true}".utf8)
        let key = Data(0..<32)
        try fixture.keys.add(Data(key.base64EncodedString().utf8))
        try JLUT1.seal(raw, name: "session", key: key).write(to: encrypted)
        try raw.write(to: root.appendingPathComponent("calendar.json"))
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("outside"), withDestinationURL: URL(fileURLWithPath: "/"))
        let files = try await legacy.list()
        XCTAssertEqual(files, ["calendar.json", "data/session.enc"])
        let encryptedValue = try await legacy.read("data/session.enc") as? String
        let plainValue = try await legacy.read("calendar.json") as? String
        let missing = try await legacy.read("missing")
        XCTAssertEqual(encryptedValue, raw.base64EncodedString())
        XCTAssertEqual(plainValue, raw.base64EncodedString())
        XCTAssertTrue(missing is NSNull)
        for path in ["outside/etc/hosts", "../calendar.json"] {
            do {
                _ = try await legacy.read(path)
                XCTFail("Expected denial")
            } catch let error as HostFailure { XCTAssertEqual(error.code, "denied") }
        }
    }
    #endif
}

struct IsolatedStorage {
    let root: URL
    let keys: Keychain
    #if os(macOS)
    private let password = UUID().uuidString

    func removeStorageKey() throws {
        var item: SecKeychainItem?
        XCTAssertEqual(SecKeychainFindGenericPassword(keys.keychain, UInt32(keys.service.utf8.count), keys.service,
            UInt32(keys.account.utf8.count), keys.account, nil, nil, &item), errSecSuccess)
        XCTAssertEqual(SecKeychainItemDelete(try XCTUnwrap(item)), errSecSuccess)
    }

    func unlock() throws {
        let keychain = try XCTUnwrap(keys.keychain)
        XCTAssertEqual(SecKeychainUnlock(keychain, UInt32(password.utf8.count), password, true), errSecSuccess)
    }
    #endif

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SuperJLU-tests-" + UUID().uuidString)
        try privateDirectory(root)
        #if os(macOS)
        var keychain: SecKeychain?
        let path = root.appendingPathComponent("test.keychain").path
        // Tests must never show a Keychain password prompt: fail fast instead of asking the user.
        let interaction = SecKeychainSetUserInteractionAllowed(false)
        guard interaction == errSecSuccess else { throw KeychainFailure(status: interaction) }
        let status = SecKeychainCreate(path, UInt32(password.utf8.count), password, false, nil, &keychain)
        guard status == errSecSuccess, let keychain else { throw HostFailure("crypto", "test Keychain \(status)") }
        // Keep the throwaway keychain unlocked for the whole run (no idle or sleep lock).
        var settings = SecKeychainSettings(version: UInt32(SEC_KEYCHAIN_SETTINGS_VERS1), lockOnSleep: false,
                                           useLockInterval: false, lockInterval: UInt32(Int32.max))
        let unlocked = SecKeychainUnlock(keychain, UInt32(password.utf8.count), password, true)
        guard unlocked == errSecSuccess else {
            SecKeychainDelete(keychain)
            throw HostFailure("crypto", "Could not unlock the test keychain: \(unlocked)")
        }
        let configured = SecKeychainSetSettings(keychain, &settings)
        guard configured == errSecSuccess else {
            SecKeychainDelete(keychain)
            throw HostFailure("crypto", "Could not disable test keychain auto-lock: \(configured)")
        }
        keys = Keychain(service: appID + ".tests", keychain: keychain)
        #else
        keys = Keychain(service: appID + ".tests." + UUID().uuidString)
        #endif
    }

    #if os(iOS)
    func assertItem(account: String, shared: Bool) throws {
        let query = [kSecClass as String: kSecClassGenericPassword,
                     kSecAttrService as String: keys.service,
                     kSecAttrAccount as String: account,
                     kSecReturnAttributes as String: true,
                     kSecMatchLimit as String: kSecMatchLimitAll] as CFDictionary
        var result: CFTypeRef?
        XCTAssertEqual(SecItemCopyMatching(query, &result), errSecSuccess)
        let items = try XCTUnwrap(result as? [[String: Any]])
        XCTAssertEqual(items.count, 1)
        let attributes = try XCTUnwrap(items.first)
        let group = try XCTUnwrap(attributes[kSecAttrAccessGroup as String] as? String)
        XCTAssertEqual(group, shared ? Keychain.widgetGroup : Keychain.privateGroup)
        XCTAssertEqual(attributes[kSecAttrAccessible as String] as? String,
                       kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    }
    #endif

    func remove() {
        #if os(macOS)
        if let keychain = keys.keychain { SecKeychainDelete(keychain) }
        #else
        SecItemDelete([kSecClass as String: kSecClassGenericPassword,
                       kSecAttrService as String: keys.service] as CFDictionary)
        #endif
        try? FileManager.default.removeItem(at: root)
    }
}

extension StorageTests {
    #if os(iOS)
    func testRestoredCiphertextWithoutKeyStartsEmpty() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let folder = fixture.root.appendingPathComponent("store")
        try privateDirectory(folder)
        let old = try JLUT1.seal(Data("{}".utf8), name: "state", key: Data(0..<32))
        try old.write(to: folder.appendingPathComponent("state.enc"))
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        let state = try await disk.get("state", encrypted: true)
        XCTAssertTrue(state is NSNull)
        let didReset = try await disk.pendingReset()?.reason
        XCTAssertEqual(didReset, .keyMissing)
        let records = try await disk.list()
        XCTAssertEqual(records, [])
        let quarantine = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: fixture.root,
            includingPropertiesForKeys: nil).first { $0.lastPathComponent.hasPrefix("quarantine-") })
        XCTAssertEqual(try Data(contentsOf: quarantine.appendingPathComponent("state.enc")), old)
        try await disk.set("state", ["new": true], encrypted: true)
        let restored = try await disk.get("state", encrypted: true) as? [String: Bool]
        XCTAssertEqual(restored, ["new": true])
        XCTAssertEqual(try fixture.root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
    }

    func testSharedKeyMigrationResumesAtBothSidesOfDeletion() async throws {
        struct InjectedExit: Error {}
        for stage in ["shared-key-intent", "shared-key"] {
            let fixture = try IsolatedStorage()
            defer { fixture.remove() }
            let disk = DiskStore(root: fixture.root, keys: fixture.keys, cleanupStep: {
                if $0 == stage { throw InjectedExit() }
            })
            try privateDirectory(disk.directory)
            let key = Data(0..<32)
            try fixture.keys.sharedItem.add(key)
            try JLUT1.seal(Data("true".utf8), name: "a", key: key)
                .write(to: disk.directory.appendingPathComponent("a.enc"))
            do {
                _ = try await disk.get("a", encrypted: true)
                XCTFail("Missed key migration crash point")
            } catch is InjectedExit {}
            let intent = fixture.root.appendingPathComponent("store-shared-key-cleanup")
            XCTAssertTrue(FileManager.default.fileExists(atPath: intent.path))
            XCTAssertEqual(try fixture.keys.read(), key)
            let reopened = DiskStore(root: fixture.root, keys: fixture.keys)
            let value = try await reopened.get("a", encrypted: true)
            XCTAssertEqual(value as? Bool, true)
            XCTAssertNil(try fixture.keys.sharedItem.read())
            XCTAssertFalse(FileManager.default.fileExists(atPath: intent.path))
        }
    }

    func testOldSharedKeyMovesIntoPrivateGroup() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let old = Keychain(service: fixture.keys.service, accessGroup: Keychain.widgetGroup)
        let key = Data(0..<32)
        try old.add(key)
        let folder = fixture.root.appendingPathComponent("store")
        try privateDirectory(folder)
        try JLUT1.seal(Data("true".utf8), name: "state", key: key).write(to: folder.appendingPathComponent("state.enc"))
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        let value = try await disk.get("state", encrypted: true) as? Bool
        XCTAssertEqual(value, true)
        try fixture.assertItem(account: "storage-key", shared: false)
        XCTAssertNil(try old.read())
    }

    func testSharedKeyMigratesWhenPrivateItemContainsAnotherKey() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let old = fixture.keys.sharedItem
        let key = Data(0..<32)
        try old.add(key)
        try fixture.keys.add(Data(repeating: 42, count: 32))
        let folder = fixture.root.appendingPathComponent("store")
        try privateDirectory(folder)
        try JLUT1.seal(Data("true".utf8), name: "state", key: key).write(to: folder.appendingPathComponent("state.enc"))
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        let value = try await disk.get("state", encrypted: true) as? Bool
        XCTAssertEqual(value, true)
        XCTAssertEqual(try fixture.keys.read(), key)
        XCTAssertNil(try old.read())
    }

    func testMigrationReadbackMismatchPreservesTheSharedKey() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let shared = fixture.keys.sharedItem
        let key = Data(0..<32)
        try shared.add(key)
        let file = fixture.root.appendingPathComponent("store/core_state.enc")
        try privateDirectory(file.deletingLastPathComponent())
        let ciphertext = try JLUT1.seal(Data("true".utf8), name: "core_state", key: key)
        try ciphertext.write(to: file)
        let disk = DiskStore(root: fixture.root, keys: fixture.keys)
        do {
            try await disk.migrateFromSharedGroup { Data(repeating: 42, count: 32) }
            XCTFail("An unverified private key must not replace the shared key")
        } catch let error as HostFailure {
            XCTAssertEqual(error.code, "crypto")
            XCTAssertEqual(error.message, "Could not verify storage key migration")
        }
        XCTAssertEqual(try shared.read(), key)
        XCTAssertEqual(try Data(contentsOf: file), ciphertext)
        let reopened = DiskStore(root: fixture.root, keys: fixture.keys)
        let value = try await reopened.get("core_state", encrypted: true)
        XCTAssertEqual(value as? Bool, true)
        XCTAssertNil(try shared.read())
    }
    #endif
}
