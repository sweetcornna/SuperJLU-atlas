import CryptoKit
import Darwin
import Foundation
import notify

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

enum StorageReset: String, Error {
    case keyMissing = "key-missing"
    case corrupt
}

private struct DiskRecord {
    static let magic = Data("SJRV1".utf8)
    static let headerBytes = magic.count + MemoryLayout<UInt64>.size
    static let maxRevision = 9_007_199_254_740_991
    let rev: Int
    let value: Any?

    static func open(_ data: Data, name: String, key: Data) throws -> Self {
        guard data.starts(with: magic) else {
            return Self(rev: 0, value: try decodedJSON(JLUT1.open(data, name: name, key: key)))
        }
        guard let rev = revision(in: data) else { throw HostFailure("crypto", "Invalid revision header") }
        let payload = try JLUT1.open(Data(data.dropFirst(headerBytes)), name: "\(name)@\(rev)", key: key)
        return Self(rev: rev, value: payload.isEmpty ? nil : try decodedJSON(payload))
    }

    static func revision(in data: Data) -> Int? {
        guard data.starts(with: magic), data.count >= headerBytes else { return nil }
        let raw = data[magic.count..<headerBytes].reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
        return raw > 0 && raw <= UInt64(maxRevision) ? Int(raw) : nil
    }

    func seal(name: String, key: Data) throws -> Data {
        let header = Self.magic + withUnsafeBytes(of: UInt64(rev).bigEndian) { Data($0) }
        let payload = try value.map(encodedJSON) ?? Data()
        return try header + JLUT1.seal(payload, name: "\(name)@\(rev)", key: key)
    }
}

actor DiskStore {
    struct Stamp: Equatable {
        let inode: UInt64
        let seconds: Int
        let nanoseconds: Int
    }

    let root: URL
    let keys: Keychain
    nonisolated let changeNotification: String
    private let recoverOnRead: Bool
    #if os(iOS)
    private var prepared = false
    private var checkedSharedKey = false
    #endif
    private var reset: StorageReset?
    private var observed: [String: Stamp]?

    init(root: URL, keys: Keychain, recoverOnRead: Bool = true) {
        self.root = root
        self.keys = keys
        self.recoverOnRead = recoverOnRead
        let digest = SHA256.hash(data: Data(root.resolvingSymlinksInPath().path.utf8))
        changeNotification = appID + ".store." + Data(digest).base64EncodedString()
    }

    func takeReset() -> StorageReset? {
        defer { reset = nil }
        return reset
    }

    func changedNames() throws -> [String] {
        let current = try recordFiles().compactMapValues(stamp)
        let previous = observed ?? current
        observed = current
        return Set(previous.keys).union(current.keys).filter { previous[$0] != current[$0] }.sorted()
    }

    func get(_ name: String, encrypted: Bool) throws -> Any {
        if encrypted { return try getVersioned(name)["value"] ?? null }
        guard let data = try readIfPresent(file(name, false)) else { return null }
        return try decodedJSON(data)
    }

    func getVersioned(_ name: String) throws -> [String: Any] {
        let url = try file(name, true)
        return try read { repair in
            let record = try load(name, url, key: readKey(repair: repair), repair: repair)
            return ["value": record.value ?? null, "rev": record.rev]
        }
    }

    func set(_ name: String, _ value: Any, encrypted: Bool) throws {
        if encrypted {
            _ = try update(name, value)
        } else {
            let url = try file(name, false)
            try privateDirectory(url.deletingLastPathComponent())
            try encodedJSON(value).write(to: url, options: .atomic)
        }
    }

    func compareAndSet(_ name: String, _ expected: Int, _ value: Any) throws -> Int? {
        try update(name, value, expected: expected)
    }

    func delete(_ name: String) throws { _ = try update(name, nil) }

    func list() throws -> [String] {
        try read { repair in
            let key = try readKey(repair: repair)
            let files = try recordFiles()
            var names: [String] = []
            for (name, url) in files {
                if try load(name, url, key: key, repair: repair).value != nil { names.append(name) }
                if reset == .corrupt { return [] }
            }
            return names.sorted()
        }
    }

    private var directory: URL { root.appendingPathComponent("store", isDirectory: true) }

    private func observeRecords() throws {
        if observed == nil { observed = try recordFiles().compactMapValues(stamp) }
    }

    private func read<T>(_ body: (Bool) throws -> T) throws -> T {
        #if os(iOS)
        if !prepared, !checkedSharedKey, recoverOnRead {
            if try keys.sharedItem.read() != nil {
                return try withWriteLock { try body(true) }
            }
            checkedSharedKey = true
        }
        #endif
        if recoverOnRead { try observeRecords() }
        do {
            // Atomic replacement publishes the revision and authenticated payload together.
            return try body(false)
        } catch let reason as StorageReset {
            guard recoverOnRead else { throw HostFailure("crypto", reason.rawValue) }
            // Recheck under the writers' lock before moving a directory another process may have repaired.
            return try withWriteLock { try body(true) }
        }
    }

    private func withWriteLock<T>(_ body: () throws -> T) throws -> T {
        try privateDirectory(root)
        let fd = open(root.appendingPathComponent("store.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw HostFailure("io", "Unable to open store lock: \(errno)") }
        defer { close(fd) }
        guard flock(fd, LOCK_EX) == 0 else { throw HostFailure("io", "Unable to lock store: \(errno)") }
        #if os(iOS)
        if !prepared {
            var path = root
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try path.setResourceValues(values)
            try keys.migrateFromSharedGroup()
            prepared = true
        }
        #endif
        try observeRecords()
        return try body()
    }

    private func readKey(repair: Bool) throws -> Data? {
        if let key = try keys.read() { return key }
        guard try !recordFiles().isEmpty else { return nil }
        // The first writer installs the key before publishing its first record.
        if !repair, let key = try keys.read() { return key }
        try resetStore(.keyMissing, repair: repair)
        return nil
    }

    private func load(_ name: String, _ url: URL, key: Data?, repair: Bool) throws -> DiskRecord {
        guard let key, let data = try readIfPresent(url) else { return try absent(name) }
        do { return try DiskRecord.open(data, name: name, key: key) }
        catch {
            try resetStore(.corrupt, repair: repair)
            return try absent(name)
        }
    }

    private func absent(_ name: String) throws -> DiskRecord {
        var revision = 0
        // The directory rename also preserves the old headers. Retain their revisions after a
        // reset so a CAS read before the reset cannot recreate the lost data.
        let folders: [URL]
        do { folders = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return DiskRecord(rev: 0, value: nil) }
        for folder in folders where folder.lastPathComponent.hasPrefix("quarantine-") {
            let url = folder.appendingPathComponent(name).appendingPathExtension("enc")
            let file: FileHandle
            do { file = try FileHandle(forReadingFrom: url) }
            catch let error as CocoaError where error.code == .fileReadNoSuchFile { continue }
            defer { try? file.close() }
            let header = try file.read(upToCount: DiskRecord.headerBytes) ?? Data()
            let previous = DiskRecord.revision(in: header) ?? 0
            revision = max(revision, min(DiskRecord.maxRevision, previous + 1))
        }
        return DiskRecord(rev: revision, value: nil)
    }

    private func update(_ name: String, _ value: Any?, expected: Int? = nil) throws -> Int? {
        let url = try file(name, true)
        return try withWriteLock { () -> Int? in
            let key = try readKey(repair: true)
            let previous = try load(name, url, key: key, repair: true)
            if let expected, expected != previous.rev { return nil }
            guard previous.rev < DiskRecord.maxRevision else { throw HostFailure("io", "Store revision exhausted") }
            let next = DiskRecord(rev: previous.rev + 1, value: value)
            let data = try next.seal(name: name, key: key ?? keys.storageKey(create: true))
            try privateDirectory(directory)
            try data.write(to: url, options: .atomic)
            observed?[name] = try stamp(url)
            notify_post(changeNotification)
            return next.rev
        }
    }

    private func resetStore(_ reason: StorageReset, repair: Bool) throws {
        guard repair else { throw reason }
        let target = root.appendingPathComponent("quarantine-\(reason.rawValue)-" + UUID().uuidString)
        try FileManager.default.moveItem(at: directory, to: target)
        reset = reason
        observed = [:]
        notify_post(changeNotification)
    }

    private func recordFiles() throws -> [String: URL] {
        let files: [URL]
        do { files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isRegularFileKey]) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return [:] }
        var records: [String: URL] = [:]
        for file in files where file.pathExtension == "enc" {
            let name = file.deletingPathExtension().lastPathComponent
            if validName(name), try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true {
                records[name] = file
            }
        }
        return records
    }

    private func stamp(_ url: URL) throws -> Stamp? {
        var stat = Darwin.stat()
        if lstat(url.path, &stat) != 0 {
            if errno == ENOENT { return nil }
            throw HostFailure("io", "Unable to stat store record: \(errno)")
        }
        return Stamp(inode: stat.st_ino, seconds: stat.st_mtimespec.tv_sec, nanoseconds: stat.st_mtimespec.tv_nsec)
    }

    private func file(_ name: String, _ encrypted: Bool) throws -> URL {
        guard validName(name) else { throw HostFailure.invalid("storage name") }
        let folder = encrypted ? directory : root.appendingPathComponent("prefs")
        return folder.appendingPathComponent(name).appendingPathExtension(encrypted ? "enc" : "json")
    }
}
