import CryptoKit
import Foundation
import Security

enum JLUT1 {
    static let magic = Data("JLUT1".utf8)

    static func seal(_ data: Data, name: String, key: Data, nonce: AES.GCM.Nonce = .init()) throws -> Data {
        guard key.count == 32 else { throw HostFailure("crypto", "Invalid AES-256 key") }
        do {
            let box = try AES.GCM.seal(data, using: SymmetricKey(data: key), nonce: nonce,
                                      authenticating: Data("jlu-toolkit:\(name)".utf8))
            return magic + box.combined!
        } catch {
            throw HostFailure("crypto", "Could not encrypt \(name)")
        }
    }

    static func open(_ data: Data, name: String, key: Data) throws -> Data {
        guard key.count == 32, data.count >= 33, data.starts(with: magic) else {
            throw HostFailure("crypto", "Invalid JLUT1 record or AES-256 key")
        }
        do {
            let box = try AES.GCM.SealedBox(combined: data.dropFirst(magic.count))
            return try AES.GCM.open(box, using: SymmetricKey(data: key),
                                    authenticating: Data("jlu-toolkit:\(name)".utf8))
        } catch {
            throw HostFailure("crypto", "Could not authenticate \(name)")
        }
    }
}

struct Keychain {
    var service: String
    var account = "storage-key"
    var accessGroup: String? = nil
    #if os(macOS)
    var keychain: SecKeychain? = nil
    var trustedExecutables: [URL] = []
    #endif

    private var query: [String: Any] {
        var result: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        result[kSecAttrAccessGroup as String] = accessGroup
        #if os(macOS)
        if let keychain { result[kSecMatchSearchList as String] = [keychain] }
        #endif
        return result
    }

    func read() throws -> Data? {
        var attributes = query
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = value as? Data else { throw failure(status) }
        return data
    }

    @discardableResult
    func add(_ data: Data) throws -> Bool {
        var attributes = query
        attributes[kSecValueData as String] = data
        #if os(iOS)
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        #else
        attributes.removeValue(forKey: kSecMatchSearchList as String)
        attributes[kSecUseKeychain as String] = keychain
        if !trustedExecutables.isEmpty {
            let trusted = try trustedExecutables.map { url in
                var app: SecTrustedApplication?
                let status = SecTrustedApplicationCreateFromPath(url.path, &app)
                guard status == errSecSuccess, let app else { throw failure(status) }
                return app
            }
            var access: SecAccess?
            let status = SecAccessCreate("SuperJLU storage" as CFString, trusted as CFArray, &access)
            guard status == errSecSuccess, let access else { throw failure(status) }
            attributes[kSecAttrAccess as String] = access
        }
        #endif
        let status = SecItemAdd(attributes as CFDictionary, nil)
        if status == errSecDuplicateItem { return false }
        guard status == errSecSuccess else { throw failure(status) }
        return true
    }

    func storageKey(create: Bool) throws -> Data {
        if let key = try read() { return key }
        guard create else { throw HostFailure("crypto", "Storage key is missing") }
        let candidate = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        // An App and a CLI may race to create their shared key.
        if try add(candidate) { return candidate }
        return try storageKey(create: false)
    }

    private func failure(_ status: OSStatus) -> HostFailure {
        HostFailure("crypto", "Keychain: \(SecCopyErrorMessageString(status, nil) as String? ?? String(status))")
    }
}

actor DiskStore {
    let root: URL
    let keys: Keychain

    init(root: URL, keys: Keychain) {
        self.root = root
        self.keys = keys
    }

    func get(_ name: String, encrypted: Bool) throws -> Any {
        let url = try file(name, encrypted)
        guard let data = try readIfPresent(url) else { return null }
        if !encrypted { return try decodedJSON(data) }
        return try decodedJSON(JLUT1.open(data, name: name, key: keys.storageKey(create: false)))
    }

    func set(_ name: String, _ value: Any, encrypted: Bool) throws {
        let url = try file(name, encrypted)
        let data = try encodedJSON(value)
        let record = try encrypted ? JLUT1.seal(data, name: name, key: keys.storageKey(create: true)) : data
        try privateDirectory(url.deletingLastPathComponent())
        try record.write(to: url, options: .atomic)
    }

    func delete(_ name: String) throws {
        do { try FileManager.default.removeItem(at: file(name, true)) }
        catch let error as CocoaError where error.code == .fileNoSuchFile {}
    }

    func list() throws -> [String] {
        let files: [URL]
        do {
            files = try FileManager.default.contentsOfDirectory(at: root.appendingPathComponent("store"),
                                                               includingPropertiesForKeys: [.isRegularFileKey])
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile { return [] }
        return try files.filter { file in
            guard file.pathExtension == "enc" else { return false }
            return try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
        }
            .map { $0.deletingPathExtension().lastPathComponent }.filter(validName).sorted()
    }

    private func file(_ name: String, _ encrypted: Bool) throws -> URL {
        guard validName(name) else { throw HostFailure.invalid("storage name") }
        return root.appendingPathComponent(encrypted ? "store" : "prefs")
            .appendingPathComponent(name).appendingPathExtension(encrypted ? "enc" : "json")
    }
}
