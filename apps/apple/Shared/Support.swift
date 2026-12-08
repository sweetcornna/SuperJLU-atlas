import Foundation

let appID = "io.github.sweetcornna.superjlu"
let appGroup = "group." + appID

struct HostFailure: Error {
    let code: String
    let message: String

    init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }

    static func invalid(_ field: String) -> Self { .init("denied", "Invalid \(field)") }
    static func unsupported(_ op: String) -> Self { .init("unsupported", "\(op) is unavailable on this host") }
    var json: [String: String] { ["code": code, "message": message] }
}

let null = NSNull()

func encodedJSON(_ value: Any) throws -> Data {
    try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .sortedKeys])
}

func decodedJSON(_ data: Data) throws -> Any {
    try JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)
}

func readIfPresent(_ url: URL) throws -> Data? {
    do { return try Data(contentsOf: url) }
    catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
}

func privateDirectory(_ url: URL) throws {
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
}

func appDataDirectory(test: Bool = false) -> URL {
    let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent(appID, isDirectory: true)
    return test ? root.appendingPathComponent("bridge-test", isDirectory: true) : root
}

func validName(_ name: String) -> Bool {
    (1...64).contains(name.utf8.count) && name.utf8.allSatisfy {
        (97...122).contains($0) || (48...57).contains($0) || $0 == 95 || $0 == 45
    }
}

struct Arguments {
    let values: [Any]

    func require<T>(_ index: Int, _ type: T.Type = T.self) throws -> T {
        guard let value = optional(index, type) else { throw HostFailure.invalid("argument \(index)") }
        return value
    }

    func optional<T>(_ index: Int, _ type: T.Type = T.self) -> T? {
        values.indices.contains(index) ? values[index] as? T : nil
    }
}

enum SchoolTime {
    static let zone = TimeZone(identifier: "Asia/Shanghai")!
    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }

    static func parse(_ value: String) -> Date? {
        let style = Date.ISO8601FormatStyle(timeZone: zone)
        for format in [style.time(includingFractionalSeconds: true), style] {
            if let date = try? format.parse(value) { return date }
        }
        let local = style.year().month().day().time(includingFractionalSeconds: false)
        return (try? local.parse(value)) ?? (try? local.time(includingFractionalSeconds: true).parse(value))
    }
}
