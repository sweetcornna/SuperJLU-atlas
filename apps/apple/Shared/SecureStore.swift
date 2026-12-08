import CryptoKit
import Foundation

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

extension Keychain {
    func storageKey(create: Bool) throws -> Data {
        if let key = try read() { return key }
        guard create else { throw HostFailure("crypto", "Storage key is missing") }
        let candidate = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        // An App and a CLI may race to create their shared key.
        if try add(candidate) { return candidate }
        return try storageKey(create: false)
    }
}

actor DiskStore {
    let root: URL
    let keys: Keychain
    #if os(iOS)
    private var prepared = false
    private var didReset = false

    func takeReset() -> Bool {
        defer { didReset = false }
        return didReset
    }

    private func prepare() throws {
        guard !prepared else { return }
        try privateDirectory(root)
        var directory = root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        try keys.migrateFromSharedGroup()
        if try !listRecords().isEmpty, try keys.read() == nil {
            let quarantine = root.appendingPathComponent("quarantine-" + UUID().uuidString)
            try FileManager.default.moveItem(at: root.appendingPathComponent("store"), to: quarantine)
            didReset = true
        }
        prepared = true
    }
    #endif

    init(root: URL, keys: Keychain) {
        self.root = root
        self.keys = keys
    }

    func get(_ name: String, encrypted: Bool) throws -> Any {
        #if os(iOS)
        try prepare()
        #endif
        let url = try file(name, encrypted)
        guard let data = try readIfPresent(url) else { return null }
        if !encrypted { return try decodedJSON(data) }
        return try decodedJSON(JLUT1.open(data, name: name, key: keys.storageKey(create: false)))
    }

    func set(_ name: String, _ value: Any, encrypted: Bool) throws {
        #if os(iOS)
        try prepare()
        #endif
        let url = try file(name, encrypted)
        let data = try encodedJSON(value)
        let record = try encrypted ? JLUT1.seal(data, name: name, key: keys.storageKey(create: true)) : data
        try privateDirectory(url.deletingLastPathComponent())
        try record.write(to: url, options: .atomic)
    }

    func delete(_ name: String) throws {
        #if os(iOS)
        try prepare()
        #endif
        do { try FileManager.default.removeItem(at: file(name, true)) }
        catch let error as CocoaError where error.code == .fileNoSuchFile {}
    }

    func list() throws -> [String] {
        #if os(iOS)
        try prepare()
        #endif
        return try listRecords()
    }

    private func listRecords() throws -> [String] {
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
