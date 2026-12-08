import Foundation
import Security

struct Keychain {
    var service: String
    var account = "storage-key"
    #if os(macOS)
    var keychain: SecKeychain? = nil
    var trustedExecutables: [URL] = []
    #endif

    private var query: [String: Any] {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        #if os(macOS)
        if let keychain {
            var scoped = item
            scoped[kSecMatchSearchList as String] = [keychain]
            return scoped
        }
        #endif
        return item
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
        // The first signed keychain access group is the default for new items.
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

    #if os(iOS)
    func replace(_ data: Data) throws {
        if try add(data) { return }
        let update = [kSecValueData as String: data] as CFDictionary
        let status = SecItemUpdate(query as CFDictionary, update)
        guard status == errSecSuccess else { throw failure(status) }
    }
    #endif

    private func failure(_ status: OSStatus) -> HostFailure {
        HostFailure("crypto", "Keychain: \(SecCopyErrorMessageString(status, nil) as String? ?? String(status))")
    }
}
