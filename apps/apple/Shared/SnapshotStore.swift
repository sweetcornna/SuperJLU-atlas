import Darwin
import Foundation
import OSLog

#if os(iOS)
import Security

enum SnapshotRecord {
    static let compressionThreshold = 32 * 1024
    private static let compressedHeader = Data("LZFSE".utf8)

    static func encode(_ json: Data) throws -> Data {
        guard json.count > compressionThreshold else { return json }
        let compressed = try (json as NSData).compressed(using: .lzfse) as Data
        return compressedHeader + compressed
    }

    static func decode(_ record: Data) throws -> Data {
        guard record.starts(with: compressedHeader) else { return record }
        let compressed = record.dropFirst(compressedHeader.count) as NSData
        return try compressed.decompressed(using: .lzfse) as Data
    }
}
#endif

struct SnapshotStore {
    let url: URL
    private static let logger = Logger(subsystem: appID, category: "widget")
    #if os(iOS)
    static let appGroup = "group." + appID
    static let widgetService: String = {
        #if DEBUG
        appID + ".debug"
        #else
        appID
        #endif
    }()
    let legacy: Keychain

    static func shared() throws -> Self {
        guard let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
            throw HostFailure("io", "Widget snapshot container is unavailable")
        }
        var directory = root.appendingPathComponent("WidgetSnapshot", isDirectory: true)
        try privateDirectory(directory)
        do {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
        } catch {
            logger.error("Could not exclude widget cache from backups: \(error.localizedDescription, privacy: .public)")
        }
        return Self(root: directory, service: widgetService)
    }

    init(root: URL, service: String) {
        url = root.appendingPathComponent("widget-snapshot-\(service)")
        legacy = Keychain(service: service, account: "widget-snapshot", accessGroup: Keychain.widgetGroup)
    }
    #else
    init(root: URL) {
        url = root.appendingPathComponent("widget-snapshot.json")
    }
    #endif

    private var epochURL: URL { url.appendingPathExtension("epoch") }

    func write(_ snapshot: [String: Any]) throws {
        try withLock {
            var snapshot = snapshot
            snapshot["archiveCleanup"] = try readIfPresent(epochURL).map { String(decoding: $0, as: UTF8.self) }
            let json = try encodedJSON(snapshot)
            #if os(iOS)
            let record = try SnapshotRecord.encode(json)
            try record.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            Self.logger.info("Widget snapshot original_bytes=\(json.count, privacy: .public) stored_bytes=\(record.count, privacy: .public)")
            #else
            try json.write(to: url, options: .atomic)
            #endif
        }
    }

    enum Availability {
        case snapshot(ScheduleSnapshot), missing, locked

        var snapshot: ScheduleSnapshot? {
            if case .snapshot(let value) = self { return value }
            return nil
        }

        func retry(at date: Date) -> Date? {
            if case .locked = self { return date.addingTimeInterval(15 * 60) }
            return nil
        }
    }

    static func load(_ read: () throws -> Data?) -> Availability {
        do {
            guard let record = try read(), !record.isEmpty else { return .missing }
            #if os(iOS)
            return .snapshot(try ScheduleSnapshot.decode(SnapshotRecord.decode(record)))
            #else
            return .snapshot(try ScheduleSnapshot.decode(record))
            #endif
        } catch {
            #if os(iOS)
            if (error as? KeychainFailure)?.status == errSecInteractionNotAllowed ||
                (error as? CocoaError)?.code == .fileReadNoPermission { return .locked }
            #endif
            logger.error("Could not read snapshot: \(error.localizedDescription, privacy: .public)")
            return .missing
        }
    }

    func withAvailability<T>(_ consume: (Availability) -> T) -> T {
        do {
            return try withLock {
                let epoch = try readIfPresent(epochURL).map { String(decoding: $0, as: UTF8.self) }
                let availability = Self.load {
                    if let record = try readIfPresent(url) { return record }
                    #if os(iOS)
                    if epoch == nil { return try legacy.read() }
                    #endif
                    return nil
                }
                if let snapshot = availability.snapshot, snapshot.archiveCleanup != epoch { return consume(.missing) }
                return consume(availability)
            }
        } catch {
            Self.logger.error("Could not open snapshot: \(error.localizedDescription, privacy: .public)")
            return consume(.locked)
        }
    }

    func read() -> ScheduleSnapshot? { withAvailability { $0.snapshot } }

    func invalidate(_ id: UUID) throws {
        try withLock {
            var protection: Data.WritingOptions = .atomic
            #if os(iOS)
            protection.insert(.completeFileProtectionUntilFirstUserAuthentication)
            #endif
            try Data(id.uuidString.utf8).write(to: epochURL, options: protection)
        }
    }

    func removeInvalidated() throws {
        try withLock {
            do { try FileManager.default.removeItem(at: url) }
            catch let error as CocoaError where error.code == .fileNoSuchFile {}
        }
    }

    #if os(iOS)
    func retireLegacySnapshot() {
        do {
            try withLock {
                if try readIfPresent(epochURL) != nil || readIfPresent(url) != nil { try legacy.delete() }
            }
        } catch {
            Self.logger.error("Could not retire legacy snapshot: \(error.localizedDescription, privacy: .public)")
        }
    }
    #endif

    private func withLock<T>(_ body: () throws -> T) throws -> T {
        try privateDirectory(url.deletingLastPathComponent())
        let fd = open(url.appendingPathExtension("lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw HostFailure("io", "Unable to open snapshot lock: \(errno)") }
        defer { close(fd) }
        guard flock(fd, LOCK_EX) == 0 else { throw HostFailure("io", "Unable to lock snapshot: \(errno)") }
        return try body()
    }
}
