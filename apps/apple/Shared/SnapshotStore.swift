import Foundation

#if os(iOS)
import OSLog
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
    #if os(iOS)
    static let widgetService: String = {
        #if DEBUG
        appID + ".debug"
        #else
        appID
        #endif
    }()
    let item: Keychain
    private static let logger = Logger(subsystem: appID, category: "widget")

    init(service: String = widgetService) {
        item = Keychain(service: service, account: "widget-snapshot", accessGroup: Keychain.widgetGroup)
    }

    func write(_ json: Data) throws {
        let record = try SnapshotRecord.encode(json)
        try item.replace(record)
        Self.logger.info("Widget snapshot original_bytes=\(json.count, privacy: .public) stored_bytes=\(record.count, privacy: .public)")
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
            guard let record = try read() else { return .missing }
            return .snapshot(try ScheduleSnapshot.decode(SnapshotRecord.decode(record)))
        } catch let error as KeychainFailure where error.status == errSecInteractionNotAllowed {
            return .locked
        } catch {
            return .missing
        }
    }

    func availability() -> Availability { Self.load(item.read) }
    func read() -> ScheduleSnapshot? { availability().snapshot }
    func clear() throws { try item.delete() }
    #else
    let url: URL

    init(root: URL) {
        url = root.appendingPathComponent("widget-snapshot.json")
    }

    func write(_ json: Data) throws {
        try privateDirectory(url.deletingLastPathComponent())
        try json.write(to: url, options: .atomic)
    }

    func read() -> ScheduleSnapshot? {
        try? ScheduleSnapshot.decode(Data(contentsOf: url))
    }

    func clear() throws {
        do { try FileManager.default.removeItem(at: url) }
        catch let error as CocoaError where error.code == .fileNoSuchFile {}
    }
    #endif
}
