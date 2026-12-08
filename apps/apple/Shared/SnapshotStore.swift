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
    private static let logger = Logger(subsystem: appID, category: "widget")
    #if os(iOS)
    static let widgetService: String = {
        #if DEBUG
        appID + ".debug"
        #else
        appID
        #endif
    }()
    let item: Keychain

    init(service: String = widgetService) {
        item = Keychain(service: service, account: "widget-snapshot", accessGroup: Keychain.widgetGroup)
    }

    func write(_ snapshot: [String: Any]) throws {
        let json = try encodedJSON(snapshot)
        let record = try SnapshotRecord.encode(json)
        try item.replace(record)
        Self.logger.info("Widget snapshot original_bytes=\(json.count, privacy: .public) stored_bytes=\(record.count, privacy: .public)")
    }

    func clear() throws { try item.delete() }
    #else
    let url: URL

    init(root: URL) {
        url = root.appendingPathComponent("widget-snapshot.json")
    }

    private var epochURL: URL { url.appendingPathExtension("epoch") }

    func write(_ snapshot: [String: Any]) throws {
        try withLock {
            var snapshot = snapshot
            snapshot["archiveCleanup"] = try readIfPresent(epochURL).map { String(decoding: $0, as: UTF8.self) }
            try encodedJSON(snapshot).write(to: url, options: .atomic)
        }
    }
    #endif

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
            if let failure = error as? KeychainFailure,
               [errSecInteractionNotAllowed, errSecNotAvailable, errSecServiceNotAvailable,
                errSecInternalComponent].contains(failure.status) { return .locked }
            #endif
            logger.error("Could not read snapshot: \(error.localizedDescription, privacy: .public)")
            return .missing
        }
    }

    func withAvailability<T>(_ consume: (Availability) -> T) -> T {
        #if os(iOS)
        consume(Self.load(item.read))
        #else
        do {
            return try withLock {
                let epoch = try readIfPresent(epochURL).map { String(decoding: $0, as: UTF8.self) }
                let availability = Self.load { try readIfPresent(url) }
                if let snapshot = availability.snapshot, snapshot.archiveCleanup != epoch { return consume(.missing) }
                return consume(availability)
            }
        } catch {
            Self.logger.error("Could not open snapshot: \(error.localizedDescription, privacy: .public)")
            return consume(.locked)
        }
        #endif
    }

    func read() -> ScheduleSnapshot? { withAvailability { $0.snapshot } }

    #if os(macOS)
    func invalidate(_ id: UUID) throws {
        try withLock {
            try Data(id.uuidString.utf8).write(to: epochURL, options: .atomic)
        }
    }

    func removeInvalidated() throws {
        try withLock {
            do { try FileManager.default.removeItem(at: url) }
            catch let error as CocoaError where error.code == .fileNoSuchFile {}
        }
    }

    private func withLock<T>(_ body: () throws -> T) throws -> T {
        try privateDirectory(url.deletingLastPathComponent())
        let fd = open(url.appendingPathExtension("lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw HostFailure("io", "Unable to open snapshot lock: \(errno)") }
        defer { close(fd) }
        guard flock(fd, LOCK_EX) == 0 else { throw HostFailure("io", "Unable to lock snapshot: \(errno)") }
        return try body()
    }
    #endif
}
