import CryptoKit
import Darwin
import Foundation
import Security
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

enum StorageReset: String, Codable, Error {
    case keyMissing = "key-missing"
    case corrupt
}

struct ResetNotice: Codable, Equatable {
    let generation: Int
    let reason: StorageReset
}

private struct ArchiveState: Codable {
    var generation = 0
    var pending: ResetNotice?
    var movingTo: String?
    var clearing: Bool?
    var lastClear: Int?

    var baseRevision: Int { generation << 32 }
    static let sequenceLimit = 0xffff_ffff
    static let generationLimit = DiskRecord.maxRevision >> 32
}

private struct KeychainRebinding: Error {}

private struct DiskRecord {
    static let magic = Data("SJRV1".utf8)
    static let headerBytes = magic.count + MemoryLayout<UInt64>.size
    static let maxRevision = 9_007_199_254_740_991
    let rev: Int
    let value: Any?

    static func open(_ data: Data, name: String, key: Data) throws -> Self {
        let (rev, payload) = try decrypt(data, name: name, key: key)
        return Self(rev: rev, value: payload.isEmpty && rev != 0 ? nil : try decodedJSON(payload))
    }

    static func decrypt(_ data: Data, name: String, key: Data) throws -> (Int, Data) {
        guard data.starts(with: magic) else {
            return (0, try JLUT1.open(data, name: name, key: key))
        }
        guard let rev = revision(in: data) else { throw HostFailure("crypto", "Invalid revision header") }
        let payload = try JLUT1.open(Data(data.dropFirst(headerBytes)), name: "\(name)@\(rev)", key: key)
        return (rev, payload)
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
    let recoverOnRead: Bool
    #if os(iOS)
    private var prepared = false
    private var checkedSharedKey = false
    #endif
    private var observed: [String: Stamp]?

    init(root: URL, keys: Keychain, recoverOnRead: Bool = true) {
        self.root = root
        self.keys = keys
        self.recoverOnRead = recoverOnRead
        let digest = SHA256.hash(data: Data(root.resolvingSymlinksInPath().path.utf8))
        changeNotification = appID + ".store." + Data(digest).base64EncodedString()
    }

    func pendingReset() throws -> ResetNotice? {
        let state = try archiveState()
        guard let pending = state.pending, state.movingTo == nil else { return nil }
        // A crash can occur after core_state is committed and before the native marker is cleared.
        if let data = try readIfPresent(file("core_state", true)),
           let key = try readKey(repair: false),
           let record = try? DiskRecord.open(data, name: "core_state", key: key),
           confirmsReset(record, pending) {
            return nil
        }
        return pending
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
            var key = try readKey(repair: repair)
            let record = try load(name, url, key: &key, repair: repair)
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
            let generation = try archiveState().generation
            var key = try readKey(repair: repair)
            let files = try recordFiles()
            var names: [String] = []
            for (name, url) in files {
                if try load(name, url, key: &key, repair: repair).value != nil { names.append(name) }
                if repair, try archiveState().generation != generation { return [] }
            }
            return names.sorted()
        }
    }

    func clearAll(snapshots: SnapshotStore) throws {
        try withWriteLock {
            try snapshots.clear()
            var state = try archiveState()
            try advanceGeneration(&state)
            state.pending = nil
            state.clearing = true
            state.lastClear = state.generation
            try save(state)
            try finishReset(&state)
        }
    }

    func lastClearGeneration() throws -> Int? { try archiveState().lastClear }

    func publishSnapshot(_ data: Data, to snapshots: SnapshotStore) throws {
        try withWriteLock { try snapshots.write(data) }
    }

    func expireQuarantine() throws {
        let expired = try quarantineFolders(expiredBefore: .now.addingTimeInterval(-30 * 24 * 3600))
        if !expired.isEmpty {
            try withWriteLock {
                for folder in expired where FileManager.default.fileExists(atPath: folder.path) {
                    try FileManager.default.removeItem(at: folder)
                }
            }
        }
    }

    nonisolated var directory: URL { root.appendingPathComponent("store", isDirectory: true) }
    private var archiveStateURL: URL { root.appendingPathComponent("store-state.json") }

    private func archiveState() throws -> ArchiveState {
        guard let data = try readIfPresent(archiveStateURL) else { return ArchiveState() }
        return try JSONDecoder().decode(ArchiveState.self, from: data)
    }

    private func save(_ state: ArchiveState) throws {
        try JSONEncoder().encode(state).write(to: archiveStateURL, options: .atomic)
    }

    private func finishReset(_ state: inout ArchiveState) throws {
        if state.clearing == true {
            try removeIfPresent(directory)
            for folder in try quarantineFolders() { try FileManager.default.removeItem(at: folder) }
            #if os(macOS)
            try removeIfPresent(keychainBinding)
            #endif
            state.clearing = nil
            try save(state)
            notify_post(changeNotification)
            return
        }
        guard let target = state.movingTo else { return }
        let quarantine = root.appendingPathComponent(target, isDirectory: true)
        if !FileManager.default.fileExists(atPath: quarantine.path) {
            try FileManager.default.moveItem(at: directory, to: quarantine)
        }
        state.movingTo = nil
        try save(state)
        notify_post(changeNotification)
    }

    private func removeIfPresent(_ file: URL) throws {
        do { try FileManager.default.removeItem(at: file) }
        catch let error as CocoaError where error.code == .fileNoSuchFile {}
    }

    private func observeRecords() throws {
        if observed == nil { observed = try recordFiles().compactMapValues(stamp) }
    }

    private func read<T>(_ body: (Bool) throws -> T) throws -> T {
        if recoverOnRead { try observeRecords() }
        while true {
            let before = try archiveState()
            do {
                if before.clearing == true {
                    guard recoverOnRead else { throw HostFailure("crypto", "Storage reset is in progress") }
                    return try withStorageLock { try body(true) }
                }
                if let reason = before.pending?.reason, before.movingTo != nil { throw reason }
                #if os(iOS)
                if !prepared, !checkedSharedKey, recoverOnRead, FileManager.default.fileExists(atPath: directory.path) {
                    if try readStorageKey(keys.sharedItem, retryMissing: false) != nil {
                        return try withStorageLock {
                            try prepareStorage()
                            return try body(true)
                        }
                    }
                    checkedSharedKey = true
                }
                #endif
                let result = try body(false)
                let after = try archiveState()
                if before.generation == after.generation { return result }
            } catch is KeychainRebinding {
                return try withStorageLock { try body(true) }
            } catch let reason as StorageReset {
                guard recoverOnRead else { throw HostFailure("crypto", reason.rawValue) }
                // Recheck under the writers' lock before moving an archive another process may have repaired.
                return try withStorageLock {
                    #if os(iOS)
                    try prepareStorage()
                    #endif
                    return try body(true)
                }
            }
        }
    }

    private func withWriteLock<T>(_ body: () throws -> T) throws -> T {
        try privateDirectory(root)
        let fd = open(root.appendingPathComponent("store.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw HostFailure("io", "Unable to open store lock: \(errno)") }
        defer { close(fd) }
        guard flock(fd, LOCK_EX) == 0 else { throw HostFailure("io", "Unable to lock store: \(errno)") }
        var state = try archiveState()
        try finishReset(&state)
        try observeRecords()
        return try body()
    }

    private func withStorageLock<T>(_ body: () throws -> T) throws -> T {
        #if os(macOS)
        // Take the process-wide interaction lock before the archive's cross-process lock.
        return try Keychain.withoutInteraction { try withWriteLock(body) }
        #else
        return try withWriteLock(body)
        #endif
    }

    #if os(iOS)
    private func prepareStorage() throws {
        if !prepared {
            var path = root
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try path.setResourceValues(values)
            try migrateFromSharedGroup()
            prepared = true
        }
    }
    #endif

    private func readStorageKey(_ item: Keychain, retryMissing: Bool) throws -> Data? {
        func read() throws -> Data? {
            let value = try item.read()
            if let value, value.count != 32 { throw HostFailure("crypto", "Invalid storage key length") }
            return value
        }
        return try retryKeychain(while: { retryMissing && $0 == nil }, read)
    }

    func retryKeychain<T>(while retry: (T) -> Bool = { _ in false }, _ operation: () throws -> T) throws -> T {
        for delay: useconds_t in [20_000, 80_000] {
            do {
                let value = try operation()
                if !retry(value) { return value }
            } catch let error as KeychainFailure where [errSecInteractionNotAllowed, errSecNotAvailable,
                                                        errSecServiceNotAvailable, errSecInternalComponent].contains(error.status) {}
            usleep(delay)
        }
        return try operation()
    }

    #if os(iOS)
    func migrateFromSharedGroup(readInstalledKey: (() throws -> Data?)? = nil) throws {
        let files = try recordFiles()
        let shared = keys.sharedItem
        guard !files.isEmpty, let old = try readStorageKey(shared, retryMissing: false) else { return }
        let current = try readStorageKey(keys, retryMissing: false)
        let records = try files.map { name, url in (name, try Data(contentsOf: url)) }
        func authenticated(by key: Data) -> Set<String> {
            Set(records.compactMap { name, data in
                (try? DiskRecord.decrypt(data, name: name, key: key)) == nil ? nil : name
            })
        }
        let oldRecords = authenticated(by: old)
        guard !oldRecords.isEmpty else { return }
        let currentRecords = current.map(authenticated) ?? []
        if !currentRecords.isSuperset(of: oldRecords) {
            guard currentRecords.isEmpty else { throw HostFailure("crypto", "Records use both storage keys") }
            try keys.replace(old)
        }
        let installed = try readInstalledKey.map { try $0() } ?? readStorageKey(keys, retryMissing: true)
        guard let installed,
              authenticated(by: installed).isSuperset(of: oldRecords) else {
            throw HostFailure("crypto", "Could not verify storage key migration")
        }
        try shared.delete()
    }
    #else
    private struct ArchiveKeychain: Codable {
        let path: String
        let id: UUID
    }

    private var keychainBinding: URL { root.appendingPathComponent("store-keychain") }

    private func storageKeychain(repair: Bool) throws -> Keychain {
        if keys.keychain != nil { return keys }
        let data = try readIfPresent(keychainBinding)
        let binding = data.flatMap { try? JSONDecoder().decode(ArchiveKeychain.self, from: $0) }
        let path = binding?.path ?? data.map { String(decoding: $0, as: UTF8.self) }
        var hinted: Keychain?
        if let path {
            do {
                hinted = try retryKeychain { try keys.scoped(to: (path as NSString).expandingTildeInPath) }
                if let hinted, let binding, try retryKeychain({ try hinted.archiveMarker(binding.id).exists() }) {
                    return hinted
                }
            } catch let error as KeychainFailure where error.status == errSecNoSuchKeychain {}
        }
        let records = try recordFiles()
        if records.isEmpty { return try retryKeychain { try keys.defaultScope() } }
        let candidate = try findKeychain(binding: binding, including: hinted, repair: repair) { key in
            try records.contains { name, url in
                let data = try Data(contentsOf: url)
                return (try? DiskRecord.decrypt(data, name: name, key: key)) != nil
            }
        }
        guard let candidate else { throw HostFailure("crypto", "The location of the existing archive key is unknown") }
        return candidate.scope
    }

    private func alternativeKeychain(to current: Keychain, repair: Bool,
                                     authenticates: (Data) throws -> Bool) throws -> Data? {
        guard keys.keychain == nil,
              let data = try readIfPresent(keychainBinding),
              let binding = try? JSONDecoder().decode(ArchiveKeychain.self, from: data) else { return nil }
        return try findKeychain(binding: binding, excluding: current, repair: repair, authenticates: authenticates)?.key
    }

    private func findKeychain(binding: ArchiveKeychain?, including hinted: Keychain? = nil,
                              excluding current: Keychain? = nil, repair: Bool,
                              authenticates: (Data) throws -> Bool) throws -> (scope: Keychain, key: Data)? {
        let scopes = (hinted.map { [$0] } ?? []) + (try retryKeychain { try keys.candidateScopes() })
            .filter { $0.keychain != hinted?.keychain && $0.keychain != current?.keychain }
        var unavailable: KeychainFailure?
        for scope in scopes {
            do {
                if let binding, try !retryKeychain({ try scope.archiveMarker(binding.id).exists() }) { continue }
                guard let key = try readStorageKey(scope, retryMissing: binding != nil),
                      try authenticates(key) else { continue }
                if repair { try bindKeychain(scope, id: binding?.id ?? UUID()) }
                else if recoverOnRead { throw KeychainRebinding() }
                return (scope, key)
            } catch let error as KeychainFailure {
                unavailable = error
            }
        }
        if let unavailable { throw unavailable }
        return nil
    }

    private func bindKeychain(_ scope: Keychain, id: UUID) throws {
        let marker = scope.archiveMarker(id)
        if try !marker.exists() { try marker.add(Data()) }
        let path = try scope.path()
        let home = FileManager.default.homeDirectoryForCurrentUser.path + "/"
        let portable = path.hasPrefix(home) ? "~/" + path.dropFirst(home.count) : path
        let binding = ArchiveKeychain(path: portable, id: id)
        try JSONEncoder().encode(binding).write(to: keychainBinding, options: .atomic)
    }
    #endif

    private func readKey(repair: Bool) throws -> Data? {
        guard FileManager.default.fileExists(atPath: directory.path) else { return nil }
        #if os(macOS)
        return try Keychain.withoutInteraction {
            try readKey(in: storageKeychain(repair: repair), repair: repair)
        }
        #else
        return try readKey(in: keys, repair: repair)
        #endif
    }

    private func readKey(in item: Keychain, repair: Bool) throws -> Data? {
        if let key = try readStorageKey(item, retryMissing: false) { return key }
        let records = try recordFiles()
        guard !records.isEmpty else { return nil }
        if let key = try readStorageKey(item, retryMissing: true) { return key }
        #if os(macOS)
        if let alternative = try alternativeKeychain(to: item, repair: repair, authenticates: { key in
            try records.contains { name, url in
                let data = try Data(contentsOf: url)
                return (try? DiskRecord.decrypt(data, name: name, key: key)) != nil
            }
        }) { return alternative }
        #endif
        try resetStore(.keyMissing, repair: repair)
        return nil
    }

    private func load(_ name: String, _ url: URL, key: inout Data?, repair: Bool) throws -> DiskRecord {
        guard let current = key, let data = try readIfPresent(url) else { return try absent() }
        do { return try DiskRecord.open(data, name: name, key: current) }
        catch let error as HostFailure where error.code == "crypto" {
            #if os(macOS)
            let scope = try storageKeychain(repair: repair)
            if let alternative = try alternativeKeychain(to: scope, repair: repair, authenticates: {
                (try? DiskRecord.decrypt(data, name: name, key: $0)) != nil
            }) {
                key = alternative
                return try DiskRecord.open(data, name: name, key: alternative)
            }
            #endif
            try resetStore(.corrupt, repair: repair)
            key = nil
            return try absent()
        }
    }

    private func absent() throws -> DiskRecord {
        DiskRecord(rev: try archiveState().baseRevision, value: nil)
    }

    private func quarantineFolders(expiredBefore cutoff: Date? = nil) throws -> [URL] {
        let folders: [URL]
        do {
            folders = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey])
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return []
        }
        return try folders.filter { folder in
            guard folder.lastPathComponent.hasPrefix("quarantine-") else { return false }
            let values = try folder.resourceValues(forKeys: [.isDirectoryKey, .contentModificationDateKey])
            guard values.isDirectory == true else { return false }
            guard let cutoff else { return true }
            let timestamp = folder.lastPathComponent.split(separator: "-").dropFirst().first
            let isolated = timestamp.flatMap { Double($0) }.map(Date.init(timeIntervalSince1970:)) ?? values.contentModificationDate
            return isolated.map { $0 <= cutoff } ?? false
        }
    }

    private func forgotAccount(previous: Any?, next: Any?) -> Bool {
        guard let next = next as? [String: Any], let forgotten = next["forgotten"] as? [String] else {
            return next == nil
        }
        let revisions = next["credentialRevisions"] as? [String: String] ?? [:]
        let old = previous as? [String: Any]
        let oldRevisions = old?["credentialRevisions"] as? [String: String] ?? [:]
        let oldForgotten = Set(old?["forgotten"] as? [String] ?? [])
        return forgotten.contains { !oldForgotten.contains($0) || revisions[$0] != oldRevisions[$0] }
    }

    private func confirmsReset(_ record: DiskRecord, _ pending: ResetNotice) -> Bool {
        let state = record.value as? [String: Any]
        let notice = state?["storageReset"] as? [String: Any]
        return record.rev >> 32 == pending.generation && notice?["reason"] as? String == pending.reason.rawValue
    }

    private func update(_ name: String, _ value: Any?, expected: Int? = nil) throws -> Int? {
        let url = try file(name, true)
        return try withStorageLock { () -> Int? in
            if let expected, expected >> 32 != (try archiveState()).generation { return nil }
            #if os(iOS)
            try prepareStorage()
            #endif
            var key = try readKey(repair: true)
            let previous = try load(name, url, key: &key, repair: true)
            if let expected, expected != previous.rev { return nil }
            var state = try archiveState()
            guard previous.rev < state.baseRevision + ArchiveState.sequenceLimit else {
                throw HostFailure("io", "Store revision exhausted")
            }
            let next = DiskRecord(rev: previous.rev + 1, value: value)
            #if os(macOS)
            let item = try storageKeychain(repair: true)
            let writeKey = try key ?? retryKeychain { try item.storageKey(create: true) }
            if keys.keychain == nil, try readIfPresent(keychainBinding) == nil {
                try bindKeychain(item, id: UUID())
            }
            #else
            let writeKey = try key ?? retryKeychain { try keys.storageKey(create: true) }
            #endif
            let data = try next.seal(name: name, key: writeKey)
            if name == "core_state", forgotAccount(previous: previous.value, next: value) {
                for folder in try quarantineFolders() { try FileManager.default.removeItem(at: folder) }
            }
            if name == "core_state", let pending = state.pending, confirmsReset(previous, pending) {
                state.pending = nil
                try save(state)
            }
            try privateDirectory(directory)
            try data.write(to: url, options: .atomic)
            if name == "core_state", let pending = state.pending, confirmsReset(next, pending) {
                state.pending = nil
                try save(state)
            }
            observed?[name] = try stamp(url)
            notify_post(changeNotification)
            return next.rev
        }
    }

    private func resetStore(_ reason: StorageReset, repair: Bool) throws {
        guard repair else { throw reason }
        var state = try archiveState()
        try advanceGeneration(&state)
        state.pending = ResetNotice(generation: state.generation, reason: reason)
        let timestamp = Int(Date.now.timeIntervalSince1970)
        state.movingTo = "quarantine-\(timestamp)-\(reason.rawValue)-\(UUID().uuidString)"
        try save(state)
        try finishReset(&state)
    }

    private func advanceGeneration(_ state: inout ArchiveState) throws {
        guard state.generation < ArchiveState.generationLimit else { throw HostFailure("io", "Store generation exhausted") }
        state.generation += 1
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
