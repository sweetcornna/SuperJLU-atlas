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
        try fixture.assertSharedItem(account: keys.account)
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
    func testLegacyPlainAndEncryptedFilesAndSymlinks() throws {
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
        XCTAssertEqual(try legacy.list(), ["calendar.json", "data/session.enc"])
        XCTAssertEqual(try legacy.read("data/session.enc") as? String, raw.base64EncodedString())
        XCTAssertEqual(try legacy.read("calendar.json") as? String, raw.base64EncodedString())
        XCTAssertTrue(try legacy.read("missing") is NSNull)
        XCTAssertThrowsError(try legacy.read("outside/etc/hosts"))
        XCTAssertThrowsError(try legacy.read("../calendar.json"))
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
    func assertSharedItem(account: String) throws {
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
        XCTAssertTrue(group.hasSuffix(appID + ".shared"), "Unexpected access group: \(group)")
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
