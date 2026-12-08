import Foundation

#if os(iOS)
import OSLog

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
        item = Keychain(service: service, account: "widget-snapshot")
    }

    func write(_ json: Data) throws {
        let record = try SnapshotRecord.encode(json)
        try item.replace(record)
        Self.logger.info("Widget snapshot original_bytes=\(json.count, privacy: .public) stored_bytes=\(record.count, privacy: .public)")
    }

    func read() -> ScheduleSnapshot? {
        guard let record = try? item.read() else { return nil }
        return try? ScheduleSnapshot.decode(SnapshotRecord.decode(record))
    }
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
    #endif
}
