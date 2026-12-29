import CryptoKit
import Darwin
import Foundation
import OSLog
import Security
import notify
#if os(iOS)
import WidgetKit
#endif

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
    var completedCleanup: UUID?

    var baseRevision: Int { generation << 32 }
    static let sequenceLimit = 0xffff_ffff
    static let generationLimit = DiskRecord.maxRevision >> 32

    var notificationEpoch: DiskStore.NotificationEpoch {
        .init(generation: generation, cleanup: completedCleanup)
    }
}

private struct ArchiveCleanup: Codable {
    var id = UUID()
    let generation: Int
    var reset: StorageReset?
    var quarantine: String?
    var clear = false
    var archives: [String] = []
    var notifications: [String] = []
    var coreRecord: Data?
    var emptyPlan: Data?
    var snapshotOnly: Bool?
}

struct GenerationWatermark {
    static func encode(_ generation: Int) -> Data {
        let word = withUnsafeBytes(of: UInt32(generation).bigEndian) { Data($0) }
        return word + Data(SHA256.hash(data: word))
    }

    static func decode(_ bytes: Data) throws -> Int {
        let word = bytes.prefix(4)
        guard bytes.count == 36, Data(SHA256.hash(data: word)) == bytes.dropFirst(4) else {
            throw HostFailure("io", "Invalid store generation watermark")
        }
        let generation = word.reduce(0) { ($0 << 8) | Int($1) }
        guard generation <= ArchiveState.generationLimit else { throw HostFailure("io", "Invalid store generation") }
        return generation
    }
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
    struct CleanupSequence: Equatable {
        let id: UUID
        let snapshotPending: Bool
    }

    struct Stamp: Codable, Equatable {
        let inode: UInt64
        let seconds: Int
        let nanoseconds: Int
    }

    struct NotificationEpoch: Codable, Equatable {
        let generation: Int
        let cleanup: UUID?
    }

    struct NotificationPlan {
        let epoch: NotificationEpoch
        let stamp: Stamp?
        let list: [[String: Any]]
        let registrations: [String: String]
    }

    private struct NotificationDelivery: Codable {
        let epoch: NotificationEpoch
        let plan: Stamp?
        var retired = false

        func specID(for id: String) -> String {
            guard let plan else { return id }
            // Requests left by older builds retain their system IDs until they fire or are replaced.
            let version = "\(epoch.generation).\(plan.inode).\(plan.seconds).\(plan.nanoseconds)."
            for namespace in ["superjlu.schedule.", "superjlu.test.schedule."] {
                let prefix = namespace + version
                if id.hasPrefix(prefix) { return String(id.dropFirst(prefix.count)) }
            }
            return id
        }
    }

    let root: URL
    let keys: Keychain
    nonisolated let changeNotification: String
    let recoverOnRead: Bool
    nonisolated let snapshots: SnapshotStore
    private let cleanupStep: (String) throws -> Void
    private let withdraw: (([String]) -> Void)?
    private let logger = Logger(subsystem: appID, category: "store")
    private var checkedWatermark = false
    #if os(iOS)
    private var prepared = false
    private var checkedSharedKey = false
    #endif
    private var observed: [String: Stamp]?

    init(root: URL, keys: Keychain, recoverOnRead: Bool = true, snapshots: SnapshotStore? = nil,
         withdraw: (([String]) -> Void)? = nil, cleanupStep: @escaping (String) throws -> Void = { _ in }) {
        self.root = root
        self.keys = keys
        self.recoverOnRead = recoverOnRead
        #if os(iOS)
        self.snapshots = snapshots ?? SnapshotStore(service: keys.service)
        #else
        self.snapshots = snapshots ?? SnapshotStore(root: root)
        #endif
        self.cleanupStep = cleanupStep
        self.withdraw = withdraw
        let digest = SHA256.hash(data: Data(root.resolvingSymlinksInPath().path.utf8))
        changeNotification = appID + ".store." + Data(digest).base64EncodedString()
    }

    func pendingReset() throws -> ResetNotice? {
        guard try pendingArchiveCleanup() == nil else { return nil }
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

    func changedNamesIfReady() throws -> [String]? {
        guard try pendingArchiveCleanup() == nil else { return nil }
        return try changedNames()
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

    func clearAll() throws {
        try withArchiveLock {
            // A new explicit reset also supersedes an interrupted forget or isolation.
            if let intent = try? pendingArchiveCleanup(), intent.clear {
                try finishCleanup(intent)
                return
            }
            var intent = ArchiveCleanup(generation: try nextGeneration())
            intent.clear = true
            intent.archives = try quarantineFolders().map(\.lastPathComponent).sorted()
            try beginCleanup(&intent)
        }
    }

    func changeSequence() throws -> CleanupSequence? {
        let intent = try pendingCleanup()
        guard intent == nil || intent?.snapshotOnly == true,
              let id = try archiveState().completedCleanup else { return nil }
        return CleanupSequence(id: id, snapshotPending: intent != nil)
    }

    func generation() throws -> Int { try withWriteLock { try archiveState().generation } }

    func notificationEpoch() throws -> NotificationEpoch {
        try withWriteLock { try archiveState().notificationEpoch }
    }

    func withGeneration(_ generation: Int, _ action: () -> Void) throws {
        try withWriteLock {
            if try archiveState().generation == generation { action() }
        }
    }

    #if os(iOS)
    func reloadWidget(generation: Int) throws {
        try withGeneration(generation) { WidgetCenter.shared.reloadAllTimelines() }
    }

    func maintainSnapshot() {
        do {
            try withArchiveLock {
                if let intent = try pendingCleanup() {
                    if intent.snapshotOnly == true { try finishSnapshotCleanup() }
                    else {
                        try finishCleanup(intent)
                        if try pendingCleanup() != nil { return }
                    }
                } else {
                    let generation = try archiveState().generation
                    guard let snapshot = snapshots.read(), (snapshot.archiveGeneration ?? 0) < generation else { return }
                    try snapshots.clear()
                }
                WidgetCenter.shared.reloadAllTimelines()
            }
        } catch {
            logger.error("Could not maintain widget snapshot: \(error.localizedDescription, privacy: .public)")
        }
    }
    #endif

    func publishSnapshot(_ data: [String: Any], basis: Int?) throws -> Int {
        try withWriteLock {
            let generation = try archiveState().generation
            try checkBasis(basis, generation: generation)
            #if os(iOS)
            if try pendingCleanup()?.snapshotOnly == true { try finishSnapshotCleanup() }
            #endif
            var snapshot = data
            snapshot["archiveGeneration"] = generation
            snapshot["basis"] = basis
            try snapshots.write(snapshot)
            return generation
        }
    }

    func publishNotificationPlan(_ list: [[String: Any]], basis: Int?) throws {
        try withStorageLock {
            let generation = try archiveState().generation
            try checkBasis(basis, generation: generation)
            #if os(iOS)
            try prepareStorage()
            let item = keys
            #else
            let item = try storageKeychain(repair: true)
            #endif
            let key = try retryKeychain { try item.storageKey(create: true) }
            #if os(macOS)
            if keys.keychain == nil, try readIfPresent(keychainBinding) == nil {
                try bindKeychain(item, id: UUID())
            }
            #endif
            var plan: [String: Any] = ["list": list, "generation": generation]
            plan["basis"] = basis
            let url = try file("notification-plan", true)
            let base = generation << 32
            let previous = try readIfPresent(url).flatMap(DiskRecord.revision(in:)) ?? base
            guard previous < base + ArchiveState.sequenceLimit else { throw HostFailure("io", "Reminder revision exhausted") }
            let data = try DiskRecord(rev: previous + 1, value: plan).seal(name: "notification-plan", key: key)
            try privateDirectory(directory)
            try data.write(to: url, options: .atomic)
            observed?["notification-plan"] = try stamp(url)
            notify_post(changeNotification)
        }
    }

    func notificationPlan() throws -> NotificationPlan {
        try withStorageLock {
            let epoch = try archiveState().notificationEpoch
            let url = try file("notification-plan", true)
            let version = try stamp(url)
            let registrations = notificationLedger().filter { _, delivery in
                !delivery.retired && delivery.epoch == epoch && delivery.plan != nil
            }
            return NotificationPlan(epoch: epoch, stamp: version, list: try notificationList(at: url, epoch: epoch),
                                    registrations: Dictionary(uniqueKeysWithValues: registrations.map { ($0.key, $0.value.specID(for: $0.key)) }))
        }
    }

    private func notificationList(at url: URL, epoch: NotificationEpoch) throws -> [[String: Any]] {
        guard let data = try readIfPresent(url) else { return [] }
        #if os(macOS)
        let item = try storageKeychain(repair: true)
        #else
        let item = keys
        #endif
        guard let key = try readStorageKey(item, retryMissing: false) else { return [] }
        do {
            let record = try DiskRecord.open(data, name: "notification-plan", key: key)
            if let stored = record.value as? [String: Any], stored["generation"] as? Int == epoch.generation,
               let list = stored["list"] as? [[String: Any]] {
                return list
            }
            return record.value as? [[String: Any]] ?? []
        } catch {
            logger.error("Could not read reminder plan: \(error.localizedDescription, privacy: .public)")
            return []
        }
    }

    func currentPlan(_ plan: NotificationPlan) throws -> Bool {
        try withWriteLock { try matches(plan) }
    }

    private func matches(_ plan: NotificationPlan) throws -> Bool {
        try archiveState().notificationEpoch == plan.epoch && stamp(file("notification-plan", true)) == plan.stamp
    }

    func beginNotification(_ id: String, epoch: NotificationEpoch, plan: NotificationPlan? = nil,
                           deliver: () -> Void) throws -> Bool {
        try withWriteLock {
            guard try archiveState().notificationEpoch == epoch, try plan.map(matches) ?? true else { return false }
            var ledger = notificationLedger()
            ledger[id] = NotificationDelivery(epoch: epoch, plan: plan?.stamp)
            try saveLedger(ledger)
            deliver()
            return true
        }
    }

    func permitsNotification(_ id: String) throws -> Bool {
        try withStorageLock {
            guard let delivery = notificationLedger()[id], !delivery.retired,
                  try archiveState().notificationEpoch == delivery.epoch else { return false }
            guard let plan = delivery.plan else { return true }
            let url = try file("notification-plan", true)
            if try stamp(url) == plan { return true }
            let specID = delivery.specID(for: id)
            return try notificationList(at: url, epoch: delivery.epoch).contains { $0["id"] as? String == specID }
        }
    }

    func reconcileNotifications(_ plan: NotificationPlan, keep: Set<String>, observed: Set<String>, expired: Set<String>,
                                remove: ([String]) -> Void) throws -> Bool {
        try withWriteLock {
            guard try matches(plan) else { return false }
            var ledger = notificationLedger()
            let obsolete = ledger.filter { id, item in
                item.retired || item.epoch != plan.epoch || (item.plan != nil && !keep.contains(id))
            }
            let legacy = observed.filter { ledger[$0] == nil && !keep.contains($0) }
            let ids = Set(obsolete.keys).union(legacy).union(expired)
            if !ids.isEmpty {
                remove(Array(ids))
                for id in ids { ledger.removeValue(forKey: id) }
                try saveLedger(ledger)
            }
            return true
        }
    }

    private var notificationLedgerURL: URL { root.appendingPathComponent("notification-deliveries.json") }

    private func notificationLedger() -> [String: NotificationDelivery] {
        do {
            guard let data = try readIfPresent(notificationLedgerURL) else { return [:] }
            return try JSONDecoder().decode([String: NotificationDelivery].self, from: data)
        } catch {
            logger.error("Could not read reminder IDs: \(error.localizedDescription, privacy: .public)")
            return [:]
        }
    }

    private func saveLedger(_ ledger: [String: NotificationDelivery]) throws {
        try JSONEncoder().encode(ledger).write(to: notificationLedgerURL, options: .atomic)
    }

    private func retireNotifications(_ ids: [String]) throws {
        guard !ids.isEmpty else { return }
        var ledger = notificationLedger()
        for id in ids { ledger[id]?.retired = true }
        try saveLedger(ledger)
    }

    private func checkBasis(_ basis: Int?, generation: Int) throws {
        guard let basis else { return }
        guard basis >> 32 == generation, try revision("core_state", generation: generation) == basis else {
            throw HostFailure("conflict", "Publication is based on an older archive revision")
        }
    }

    private func revision(_ name: String, generation: Int) throws -> Int {
        let fd = open(try file(name, true).path, O_RDONLY | O_CLOEXEC)
        if fd < 0 {
            if errno == ENOENT { return generation << 32 }
            throw HostFailure("io", "Unable to read publication revision: \(errno)")
        }
        defer { close(fd) }
        var header = Data(count: DiskRecord.headerBytes)
        let count = header.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
        guard count >= 0 else { throw HostFailure("io", "Unable to read publication revision: \(errno)") }
        header.count = count
        if let revision = DiskRecord.revision(in: header) { return revision }
        if generation == 0 && header.starts(with: JLUT1.magic) { return 0 }
        throw HostFailure("crypto", "Invalid revision header")
    }

    func maintain() {
        #if os(iOS)
        if FileManager.default.fileExists(atPath: sharedKeyCleanupURL.path) {
            do { try withStorageLock { try migrateFromSharedGroup() } }
            catch { logger.error("Could not retry shared key cleanup: \(error.localizedDescription, privacy: .public)") }
        }
        #endif
        expireQuarantine()
    }

    func expireQuarantine() {
        do {
            try withArchiveLock {
                let journal = root.appendingPathComponent("quarantine-expiry.json")
                let saved = try readIfPresent(journal)
                let prior = saved.flatMap { try? JSONDecoder().decode([String].self, from: $0) } ?? []
                let expired = try quarantineFolders(expiredBefore: .now.addingTimeInterval(-30 * 24 * 3600))
                let names = Set(prior.filter(validQuarantineName)).union(expired.map(\.lastPathComponent))
                guard !names.isEmpty else { return }
                try JSONEncoder().encode(names.sorted()).write(to: journal, options: .atomic)
                var remaining: [String] = []
                for name in names.sorted() {
                    do { try removeIfPresent(root.appendingPathComponent(name)) }
                    catch {
                        remaining.append(name)
                        logger.error("Could not expire quarantine: \(error.localizedDescription, privacy: .public)")
                    }
                }
                if remaining.isEmpty { try removeIfPresent(journal) }
                else { try JSONEncoder().encode(remaining).write(to: journal, options: .atomic) }
            }
        } catch {
            logger.error("Could not expire quarantine: \(error.localizedDescription, privacy: .public)")
        }
    }

    nonisolated var directory: URL { root.appendingPathComponent("store", isDirectory: true) }
    private var archiveStateURL: URL { root.appendingPathComponent("store-state.json") }
    private var cleanupURL: URL { root.appendingPathComponent("store-cleanup.json") }
    private var watermarkURL: URL { root.appendingPathComponent("store-generation") }

    private func archiveState() throws -> ArchiveState {
        guard let data = try readIfPresent(archiveStateURL) else {
            if let watermark = try readIfPresent(watermarkURL), try GenerationWatermark.decode(watermark) > 0 {
                throw HostFailure("crypto", "Archive metadata is missing")
            }
            return ArchiveState()
        }
        guard let state = try? JSONDecoder().decode(ArchiveState.self, from: data),
              (0...ArchiveState.generationLimit).contains(state.generation) else {
            throw HostFailure("crypto", "Invalid archive metadata")
        }
        return state
    }

    private func save(_ state: ArchiveState) throws {
        try JSONEncoder().encode(state).write(to: archiveStateURL, options: .atomic)
    }

    private func pendingCleanup() throws -> ArchiveCleanup? {
        guard let bytes = try readIfPresent(cleanupURL) else { return nil }
        let intent = try JSONDecoder().decode(ArchiveCleanup.self, from: bytes)
        guard (0...ArchiveState.generationLimit).contains(intent.generation),
              intent.archives.allSatisfy(validQuarantineName),
              intent.quarantine.map(validQuarantineName) ?? true else {
            throw HostFailure("io", "Invalid archive cleanup intent")
        }
        return intent
    }

    private func pendingArchiveCleanup() throws -> ArchiveCleanup? {
        let intent = try pendingCleanup()
        return intent?.snapshotOnly == true ? nil : intent
    }

    private func validQuarantineName(_ name: String) -> Bool {
        name.hasPrefix("quarantine-") && !name.contains("/")
    }

    private func saveWatermark(_ generation: Int) throws {
        try GenerationWatermark.encode(generation).write(to: watermarkURL, options: .atomic)
        checkedWatermark = true
    }

    private func nextGeneration() throws -> Int {
        let state = try? archiveState()
        let stored = try readIfPresent(watermarkURL)
        let watermark = stored.flatMap { try? GenerationWatermark.decode($0) }
        var highest = max(state?.generation ?? 0, watermark ?? 0, (try? pendingCleanup())?.generation ?? 0)
        if watermark == nil && (state == nil || stored != nil) {
            // Upgrading a pre-watermark archive with damaged metadata: recover evidence from record headers.
            for folder in try [directory] + quarantineFolders() {
                let files: [String]
                do { files = try FileManager.default.contentsOfDirectory(atPath: folder.path) }
                catch let error as CocoaError where error.code == .fileReadNoSuchFile { continue }
                for name in files where name.hasSuffix(".enc") {
                    if let data = try readIfPresent(folder.appendingPathComponent(name)),
                       let revision = DiskRecord.revision(in: data) {
                        highest = max(highest, revision >> 32)
                    }
                }
            }
        }
        guard highest < ArchiveState.generationLimit else { throw HostFailure("io", "Store generation exhausted") }
        return highest + 1
    }

    private func beginCleanup(_ intent: inout ArchiveCleanup) throws {
        intent.notifications = notificationLedger().keys.sorted()
        try JSONEncoder().encode(intent).write(to: cleanupURL, options: .atomic)
        try cleanupStep("intent")
        try finishCleanup(intent)
    }

    private func finishCleanup(_ intent: ArchiveCleanup) throws {
        var state = intent.clear ? (try? archiveState()) ?? ArchiveState() : try archiveState()
        if !intent.clear, !FileManager.default.fileExists(atPath: archiveStateURL.path) { try save(state) }
        try saveWatermark(intent.generation)
        if intent.clear, (try? archiveState()) == nil, FileManager.default.fileExists(atPath: archiveStateURL.path) {
            try quarantineMetadata(archiveStateURL, intent)
            try cleanupStep("metadata")
        }
        #if os(iOS)
        if intent.coreRecord != nil {
            try snapshots.clear()
            try cleanupStep("snapshot")
        }
        #else
        try snapshots.invalidate(intent.id)
        try cleanupStep("snapshot-invalidated")
        do { try snapshots.removeInvalidated() }
        catch {
            if intent.clear || intent.coreRecord != nil { throw error }
            logger.error("Could not remove invalidated snapshot: \(error.localizedDescription, privacy: .public)")
        }
        try cleanupStep("snapshot")
        #endif
        if intent.clear {
            try removeIfPresent(directory)
            try cleanupStep("archive")
        } else if let folder = intent.quarantine {
            let target = root.appendingPathComponent(folder, isDirectory: true)
            if !FileManager.default.fileExists(atPath: target.path) {
                try FileManager.default.moveItem(at: directory, to: target)
                try cleanupStep("isolation")
            }
        } else {
            if let record = intent.coreRecord {
                try privateDirectory(directory)
                try record.write(to: file("core_state", true), options: .atomic)
            }
            if let emptyPlan = intent.emptyPlan {
                try emptyPlan.write(to: file("notification-plan", true), options: .atomic)
            }
            try cleanupStep("plan")
        }
        for folder in intent.archives {
            try removeIfPresent(root.appendingPathComponent(folder))
            try cleanupStep(folder)
        }
        if intent.clear {
            #if os(macOS)
            if let data = try? readIfPresent(keychainBinding), !validKeychainBinding(data) {
                try quarantineMetadata(keychainBinding, intent)
            } else {
                try removeIfPresent(keychainBinding)
            }
            try cleanupStep("binding")
            #else
            try removeIfPresent(sharedKeyCleanupURL)
            try cleanupStep("shared-key-marker")
            #endif
        }
        try retireNotifications(intent.notifications)
        if !intent.notifications.isEmpty { withdraw?(intent.notifications) }
        try cleanupStep("notifications")
        state.generation = intent.generation
        if intent.clear {
            state.pending = nil
        } else if let reason = intent.reset {
            state.pending = ResetNotice(generation: intent.generation, reason: reason)
        }
        state.clearing = nil
        state.movingTo = nil
        state.completedCleanup = intent.id
        try save(state)
        #if os(iOS)
        if intent.coreRecord == nil {
            // After this commit, a retry may only touch the shared snapshot.
            var deferred = intent
            deferred.snapshotOnly = true
            try JSONEncoder().encode(deferred).write(to: cleanupURL, options: .atomic)
            do { try finishSnapshotCleanup() }
            catch let error as KeychainFailure {
                logger.error("Deferred widget snapshot deletion: \(error.localizedDescription, privacy: .public)")
                notify_post(changeNotification)
            }
            return
        }
        #endif
        try removeIfPresent(cleanupURL)
        notify_post(changeNotification)
    }

    #if os(iOS)
    private func finishSnapshotCleanup() throws {
        try cleanupStep("snapshot-delete")
        try snapshots.clear()
        try cleanupStep("snapshot")
        try removeIfPresent(cleanupURL)
        notify_post(changeNotification)
    }
    #endif

    private func quarantineMetadata(_ source: URL, _ intent: ArchiveCleanup) throws {
        let folder = root.appendingPathComponent("quarantine-metadata-\(intent.id.uuidString)")
        try privateDirectory(folder)
        try FileManager.default.moveItem(at: source, to: folder.appendingPathComponent(source.lastPathComponent))
    }

    private func resumeCleanup() throws {
        if let intent = try pendingArchiveCleanup() {
            try finishCleanup(intent)
            return
        }
        let state = try archiveState()
        if state.clearing == true || state.movingTo != nil {
            // Resume an intent written by hosts before the cleanup file was introduced.
            var intent = ArchiveCleanup(generation: state.generation)
            intent.clear = state.clearing == true
            intent.reset = state.pending?.reason
            intent.quarantine = state.movingTo
            if intent.clear { intent.archives = try quarantineFolders().map(\.lastPathComponent).sorted() }
            try beginCleanup(&intent)
        }
        if !checkedWatermark, try readIfPresent(watermarkURL) == nil {
            try saveWatermark(state.generation)
        }
        checkedWatermark = true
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
            if try pendingArchiveCleanup() != nil {
                guard recoverOnRead else { throw HostFailure("crypto", "Storage reset is in progress") }
                return try withStorageLock { try body(true) }
            }
            let before = try archiveState()
            do {
                if before.clearing == true || before.movingTo != nil || (recoverOnRead && !checkedWatermark) {
                    guard recoverOnRead else { throw HostFailure("crypto", "Storage reset is in progress") }
                    // Existing stores need their first watermark; an entirely new empty store can stay read-only.
                    if before.clearing == true || before.movingTo != nil ||
                        FileManager.default.fileExists(atPath: archiveStateURL.path) {
                        try withWriteLock {}
                        continue
                    }
                }
                #if os(iOS)
                if !prepared, !checkedSharedKey, recoverOnRead, FileManager.default.fileExists(atPath: directory.path) {
                    if try readStorageKey(keys.sharedItem, retryMissing: false) != nil ||
                        FileManager.default.fileExists(atPath: sharedKeyCleanupURL.path) {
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
                if before.generation == after.generation, before.completedCleanup == after.completedCleanup,
                   try pendingArchiveCleanup() == nil { return result }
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

    private func withArchiveLock<T>(_ body: () throws -> T) throws -> T {
        try privateDirectory(root)
        let fd = open(root.appendingPathComponent("store.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw HostFailure("io", "Unable to open store lock: \(errno)") }
        defer { close(fd) }
        guard flock(fd, LOCK_EX) == 0 else { throw HostFailure("io", "Unable to lock store: \(errno)") }
        return try body()
    }

    private func withWriteLock<T>(_ body: () throws -> T) throws -> T {
        try withArchiveLock {
            try resumeCleanup()
            try observeRecords()
            return try body()
        }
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
    private var sharedKeyCleanupURL: URL { root.appendingPathComponent("store-shared-key-cleanup") }

    func migrateFromSharedGroup(readInstalledKey: (() throws -> Data?)? = nil) throws {
        let files = try recordFiles()
        let shared = keys.sharedItem
        let intent = sharedKeyCleanupURL
        guard !files.isEmpty else { return }
        guard let old = try readStorageKey(shared, retryMissing: false) else {
            finishKeyMigrationJournal()
            return
        }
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
        try encodedJSON(["sourceAccessGroup": shared.accessGroup, "service": shared.service, "account": shared.account])
            .write(to: intent, options: .atomic)
        try cleanupStep("shared-key-intent")
        do { try shared.delete() }
        catch {
            logger.error("Could not retire shared key: \(error.localizedDescription, privacy: .public)")
            return
        }
        try cleanupStep("shared-key")
        finishKeyMigrationJournal()
    }

    private func finishKeyMigrationJournal() {
        do { try removeIfPresent(sharedKeyCleanupURL) }
        catch { logger.error("Could not remove key migration intent: \(error.localizedDescription, privacy: .public)") }
    }
    #else
    private struct ArchiveKeychain: Codable {
        let path: String
        let id: UUID
    }

    private var keychainBinding: URL { root.appendingPathComponent("store-keychain") }

    // Never hold the archive file lock while the user answers a system prompt.
    func requestKeychainAccess() throws {
        do {
            try storageKeychain(repair: false).requestAccess()
        } catch is KeychainRebinding {
            // A relocated key already authenticated the archive. The next normal read rebinds it.
        }
    }

    private func validKeychainBinding(_ data: Data) -> Bool {
        if (try? JSONDecoder().decode(ArchiveKeychain.self, from: data)) != nil { return true }
        let path = String(decoding: data, as: UTF8.self)
        return path.hasPrefix("/") || path.hasPrefix("~/")
    }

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
            if name == "core_state", let pending = state.pending, confirmsReset(previous, pending) {
                state.pending = nil
                try save(state)
            }
            if name == "core_state", forgotAccount(previous: previous.value, next: value) {
                var intent = ArchiveCleanup(generation: state.generation)
                intent.archives = try quarantineFolders().map(\.lastPathComponent).sorted()
                intent.coreRecord = data
                let plan = try file("notification-plan", true)
                if let existing = try readIfPresent(plan) {
                    let prior = DiskRecord.revision(in: existing) ?? state.baseRevision
                    guard prior < state.baseRevision + ArchiveState.sequenceLimit else {
                        throw HostFailure("io", "Reminder revision exhausted")
                    }
                    intent.emptyPlan = try DiskRecord(rev: prior + 1, value: nil)
                        .seal(name: "notification-plan", key: writeKey)
                }
                try beginCleanup(&intent)
                state = try archiveState()
            } else {
                try privateDirectory(directory)
                try data.write(to: url, options: .atomic)
            }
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
        var intent = ArchiveCleanup(generation: try nextGeneration())
        intent.reset = reason
        let timestamp = Int(Date.now.timeIntervalSince1970)
        intent.quarantine = "quarantine-\(timestamp)-\(reason.rawValue)-\(intent.id.uuidString)"
        try beginCleanup(&intent)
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
