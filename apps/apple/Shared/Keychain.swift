import Foundation
import Security

struct KeychainFailure: LocalizedError {
    let status: OSStatus
    var errorDescription: String? {
        "Keychain: \(SecCopyErrorMessageString(status, nil) as String? ?? String(status))"
    }
}

struct Keychain {
    var service: String
    var account = "storage-key"
    #if os(iOS)
    var accessGroup: String = Keychain.privateGroup
    static var privateGroup: String {
        Bundle.main.object(forInfoDictionaryKey: "SuperJLUPrivateKeychainGroup") as! String
    }

    static var widgetGroup: String {
        Bundle.main.object(forInfoDictionaryKey: "SuperJLUWidgetKeychainGroup") as! String
    }
    #else
    var keychain: SecKeychain? = nil
    var trustedExecutables: [URL] = []
    #endif

    private var query: [String: Any] {
        var item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        #if os(iOS)
        item[kSecAttrAccessGroup as String] = accessGroup
        #else
        if let keychain { item[kSecMatchSearchList as String] = [keychain] }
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
        guard status == errSecSuccess, let data = value as? Data else { throw KeychainFailure(status: status) }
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
                guard status == errSecSuccess, let app else { throw KeychainFailure(status: status) }
                return app
            }
            var access: SecAccess?
            let status = SecAccessCreate("SuperJLU storage" as CFString, trusted as CFArray, &access)
            guard status == errSecSuccess, let access else { throw KeychainFailure(status: status) }
            attributes[kSecAttrAccess as String] = access
        }
        #endif
        let status = SecItemAdd(attributes as CFDictionary, nil)
        if status == errSecDuplicateItem { return false }
        guard status == errSecSuccess else { throw KeychainFailure(status: status) }
        return true
    }

    #if os(iOS)
    func replace(_ data: Data) throws {
        if try add(data) { return }
        let update = [kSecValueData as String: data] as CFDictionary
        let status = SecItemUpdate(query as CFDictionary, update)
        guard status == errSecSuccess else { throw KeychainFailure(status: status) }
    }
    func delete() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainFailure(status: status) }
    }

    var sharedItem: Keychain {
        Keychain(service: service, account: account, accessGroup: Self.widgetGroup)
    }

    func migrateFromSharedGroup() throws {
        let old = sharedItem
        guard let key = try old.read() else { return }
        _ = try add(key)
        try old.delete()
    }
    #endif
}
