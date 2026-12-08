import Foundation

struct ScheduleSnapshot: Decodable {
    struct Session: Decodable, Identifiable {
        let start: Date
        let end: Date
        let title: String
        let place: String
        var id: String { "\(start.timeIntervalSince1970):\(end.timeIntervalSince1970):\(title):\(place)" }
    }

    let v: Int
    let timezone: String
    let sessions: [Session]
    let strings: [String: String]
    let theme: [String: [String: String]]

    private enum CodingKeys: String, CodingKey { case v, timezone, sessions, strings, theme }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        v = try container.decode(Int.self, forKey: .v)
        timezone = try container.decode(String.self, forKey: .timezone)
        guard v == 2, timezone == "Asia/Shanghai" else { throw HostFailure.invalid("WidgetSnapshot v2") }
        sessions = try container.decode([Session].self, forKey: .sessions)
        strings = try container.decode([String: String].self, forKey: .strings)
        theme = try container.decode([String: [String: String]].self, forKey: .theme)
        guard sessions.allSatisfy({ $0.start < $0.end }) else { throw HostFailure.invalid("snapshot session dates") }
    }

    static func decode(_ data: Data) throws -> Self {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let timestamp = try decoder.singleValueContainer().decode(String.self)
            guard let date = SchoolTime.parse(timestamp) else { throw HostFailure.invalid("snapshot date") }
            return date
        }
        return try decoder.decode(Self.self, from: data)
    }

    static func read(at url: URL) -> Self? {
        (try? Data(contentsOf: url)).flatMap { try? decode($0) }
    }

    func currentOrNext(at date: Date) -> Session? {
        sessions.first { $0.end > date }
    }

    func today(at date: Date) -> [Session] {
        let day = SchoolTime.calendar.startOfDay(for: date)
        let end = SchoolTime.calendar.date(byAdding: .day, value: 1, to: day)!
        return sessions.filter { $0.start < end && $0.end > day }
    }

    func nodes(after date: Date) -> [Date] {
        Set(sessions.flatMap { [$0.start, $0.end] }.filter { $0 > date }).sorted()
    }

    func timelineDates(from date: Date) -> [Date] {
        let calendar = SchoolTime.calendar
        var boundaries = Set(nodes(after: date))
        let today = calendar.startOfDay(for: date)
        for session in sessions where session.end > today {
            let firstDay = calendar.startOfDay(for: session.start)
            let lastDay = calendar.startOfDay(for: session.end.addingTimeInterval(-0.001))
            let followingDay = calendar.date(byAdding: .day, value: 1, to: lastDay)!
            if firstDay > date { boundaries.insert(firstDay) }
            if followingDay > date { boundaries.insert(followingDay) }
        }
        return [date] + boundaries.sorted()
    }

    static func location() -> URL? {
        #if os(iOS)
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("widget-snapshot.json")
        #else
        appDataDirectory().appendingPathComponent("widget-snapshot.json")
        #endif
    }
}

#if os(macOS)
let snapshotChangedNotification = Notification.Name(appID + ".snapshot-changed")
#endif
