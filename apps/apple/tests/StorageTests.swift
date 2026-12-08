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

        let host = await AppleHost(platform: "headless", store: disk, snapshots: SnapshotStore(root: fixture.root))
        let reply = await host.reply(["id": 1, "op": "store.getVersioned", "args": ["core_state"]])
        let error = reply["error"] as? [String: String]
        XCTAssertEqual(error?["code"], "crypto")
        XCTAssertEqual(try Data(contentsOf: url), ciphertext)
        let pending = try await disk.pendingReset()
        XCTAssertNil(pending)
    }

    func testUnboundLegacyArchiveWithUnverifiedKeyIsPreserved() async throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        var original: CFArray?
        XCTAssertEqual(SecKeychainCopySearchList(&original), errSecSuccess)
        let search = try XCTUnwrap(original as? [SecKeychain])
        let keychain = try XCTUnwrap(fixture.keys.keychain)
        defer { XCTAssertEqual(SecKeychainSetSearchList(search as CFArray), errSecSuccess) }
        XCTAssertEqual(SecKeychainSetSearchList((search + [keychain]) as CFArray), errSecSuccess)
        var candidate = fixture.keys
        candidate.service += "." + UUID().uuidString
        try candidate.add(Data(repeating: 42, count: 32))
        let directory = fixture.root.appendingPathComponent("store")
        try privateDirectory(directory)
        let url = directory.appendingPathComponent("core_state.enc")
        let ciphertext = try JLUT1.seal(Data("true".utf8), name: "core_state", key: Data(0..<32))
        try ciphertext.write(to: url)
        let implicit = Keychain(service: candidate.service)
        XCTAssertNotNil(try implicit.read())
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
        var original: CFArray?
        XCTAssertEqual(SecKeychainCopySearchList(&original), errSecSuccess)
        let search = try XCTUnwrap(original as? [SecKeychain])
        let keychain = try XCTUnwrap(fixture.keys.keychain)
        defer { XCTAssertEqual(SecKeychainSetSearchList(search.filter { $0 != keychain } as CFArray), errSecSuccess) }
        XCTAssertEqual(SecKeychainSetSearchList((search + [keychain]) as CFArray), errSecSuccess)
        let implicit = Keychain(service: fixture.keys.service + "." + UUID().uuidString)
        var explicit = implicit
        explicit.keychain = keychain
        try explicit.add(Data(0..<32))
        let first = DiskStore(root: fixture.root, keys: implicit)
        try await first.set("record", "still here", encrypted: true)
        XCTAssertEqual(SecKeychainSetSearchList(search.filter { $0 != keychain } as CFArray), errSecSuccess)
        let reopened = DiskStore(root: fixture.root, keys: implicit)
        let value = try await reopened.get("record", encrypted: true) as? String
        XCTAssertEqual(value, "still here")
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

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SuperJLU-tests-" + UUID().uuidString)
        try privateDirectory(root)
        #if os(macOS)
        var keychain: SecKeychain?
        let password = UUID().uuidString
        let path = root.appendingPathComponent("test.keychain").path
        // Tests must never show a Keychain password prompt: fail fast instead of asking the user.
        _ = SecKeychainSetUserInteractionAllowed(false)
        let status = SecKeychainCreate(path, UInt32(password.utf8.count), password, false, nil, &keychain)
        guard status == errSecSuccess, let keychain else { throw HostFailure("crypto", "test Keychain \(status)") }
        // Keep the throwaway keychain unlocked for the whole run (no idle or sleep lock).
        var settings = SecKeychainSettings(version: UInt32(SEC_KEYCHAIN_SETTINGS_VERS1), lockOnSleep: false,
                                           useLockInterval: false, lockInterval: UInt32.max)
        _ = SecKeychainSetSettings(keychain, &settings)
        _ = SecKeychainUnlock(keychain, UInt32(password.utf8.count), password, true)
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
    #endif
}
