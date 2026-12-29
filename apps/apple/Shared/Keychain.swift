import Foundation
import Security

struct KeychainFailure: LocalizedError {
    let status: OSStatus
    #if os(macOS)
    var needsAuthorization: Bool {
        [errSecAuthFailed, errSecInteractionNotAllowed, errSecUserCanceled].contains(status)
    }
    #endif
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
    var userKeychains: (() throws -> [SecKeychain])? = nil
    private static let interactionLock = NSRecursiveLock()

    static func withoutInteraction<T>(_ body: () throws -> T) throws -> T {
        interactionLock.lock()
        defer { interactionLock.unlock() }
        var previous: DarwinBoolean = false
        let status = SecKeychainGetUserInteractionAllowed(&previous)
        guard status == errSecSuccess else { throw KeychainFailure(status: status) }
        let disabled = SecKeychainSetUserInteractionAllowed(false)
        guard disabled == errSecSuccess else { throw KeychainFailure(status: disabled) }
        defer { SecKeychainSetUserInteractionAllowed(previous.boolValue) }
        return try body()
    }

    func scoped(to path: String) throws -> Self {
        var opened: SecKeychain?
        let status = SecKeychainOpen(path, &opened)
        guard status == errSecSuccess, let opened else { throw KeychainFailure(status: status) }
        // SecKeychainOpen can return a reference before checking the file.
        guard FileManager.default.fileExists(atPath: path) else { throw KeychainFailure(status: errSecNoSuchKeychain) }
        var scoped = self
        scoped.keychain = opened
        return scoped
    }

    func defaultScope() throws -> Self {
        if keychain != nil { return self }
        if let userKeychains {
            guard let preferred = try userKeychains().first else { throw KeychainFailure(status: errSecNoSuchKeychain) }
            return scoped(to: preferred)
        }
        var scoped = self
        let status = SecKeychainCopyDomainDefault(.user, &scoped.keychain)
        guard status == errSecSuccess, scoped.keychain != nil else { throw KeychainFailure(status: status) }
        return scoped
    }

    func candidateScopes() throws -> [Self] {
        if keychain != nil { return [self] }
        if let userKeychains { return try userKeychains().map(scoped(to:)) }
        var list: CFArray?
        let status = SecKeychainCopyDomainSearchList(.user, &list)
        guard status == errSecSuccess else { throw KeychainFailure(status: status) }
        let preferred: Self?
        do { preferred = try defaultScope() }
        catch let error as KeychainFailure where error.status == errSecNoSuchKeychain { preferred = nil }
        return (preferred.map { [$0] } ?? []) + (list as? [SecKeychain] ?? [])
            .filter { $0 != preferred?.keychain }.map(scoped(to:))
    }

    private func scoped(to keychain: SecKeychain) -> Self {
        var scope = self
        scope.keychain = keychain
        return scope
    }

    // Only the native menu can initiate this request. Leave the prompt and password to macOS.
    func requestAccess() throws {
        Self.interactionLock.lock()
        defer { Self.interactionLock.unlock() }
        let status = SecKeychainUnlock(keychain, 0, nil, false)
        guard status == errSecSuccess else { throw KeychainFailure(status: status) }
        _ = try read()
    }

    func archiveMarker(_ id: UUID) -> Self {
        var marker = self
        marker.service = appID + ".archive"
        marker.account = "archive-" + id.uuidString
        marker.trustedExecutables = []
        return marker
    }

    func exists() throws -> Bool {
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        if status == errSecItemNotFound { return false }
        guard status == errSecSuccess else { throw KeychainFailure(status: status) }
        return true
    }

    func path() throws -> String {
        var buffer = [CChar](repeating: 0, count: Int(PATH_MAX))
        var length = UInt32(buffer.count)
        let status = SecKeychainGetPath(keychain!, &length, &buffer)
        guard status == errSecSuccess else { throw KeychainFailure(status: status) }
        return String(cString: buffer)
    }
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
        #if os(macOS)
        Self.interactionLock.lock()
        defer { Self.interactionLock.unlock() }
        #endif
        var attributes = query
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &value)
        if status == errSecItemNotFound {
            #if os(macOS)
            if let keychain {
                var state: SecKeychainStatus = 0
                let status = SecKeychainGetStatus(keychain, &state)
                guard status == errSecSuccess else { throw KeychainFailure(status: status) }
                guard state & SecKeychainStatus(kSecUnlockStateStatus) != 0 else {
                    throw KeychainFailure(status: errSecInteractionNotAllowed)
                }
            }
            #endif
            return nil
        }
        guard status == errSecSuccess, let data = value as? Data else { throw KeychainFailure(status: status) }
        return data
    }

    @discardableResult
    func add(_ data: Data) throws -> Bool {
        #if os(macOS)
        Self.interactionLock.lock()
        defer { Self.interactionLock.unlock() }
        #endif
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

    #endif
}
