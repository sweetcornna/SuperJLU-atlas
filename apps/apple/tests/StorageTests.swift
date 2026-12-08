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
        XCTAssertTrue(encrypted.starts(with: JLUT1.magic))
        let result = try await disk.get("sample", encrypted: true) as? [String: String]
        XCTAssertEqual(result, ["课程": "微积分"])
        try await disk.delete("sample")
        try await disk.delete("sample")
        let records = try await disk.list()
        XCTAssertEqual(records, [])
    }

    #if os(macOS)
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
        let status = SecKeychainCreate(path, UInt32(password.utf8.count), password, false, nil, &keychain)
        guard status == errSecSuccess, let keychain else { throw HostFailure("crypto", "test Keychain \(status)") }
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
        let didReset = await disk.takeReset()
        XCTAssertTrue(didReset)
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
    #else
    func testAppAndCLIUseTheSameExclusiveLock() throws {
        let fixture = try IsolatedStorage()
        defer { fixture.remove() }
        let app = try XCTUnwrap(AppDataLock.acquire(fixture.root))
        XCTAssertNil(try AppDataLock.acquire(fixture.root))
        app.release()
        let cli = try XCTUnwrap(AppDataLock.acquire(fixture.root))
        cli.release()
    }
    #endif
}
