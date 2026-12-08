import Foundation

struct ScheduleSnapshot: Decodable {
    struct Session: Decodable, Identifiable {
        let start: Date
        let end: Date
        let title: String
        let place: String
        let color: String?
        var id: String { "\(start.timeIntervalSince1970):\(end.timeIntervalSince1970):\(title):\(place)" }
    }

    let v: Int
    let timezone: String
    let termStart: Date?
    let generatedAt: Date?
    let sessions: [Session]
    let strings: [String: String]
    let theme: [String: [String: String]]

    private enum CodingKeys: String, CodingKey { case v, timezone, termStart, generatedAt, sessions, strings, theme }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        v = try container.decode(Int.self, forKey: .v)
        timezone = try container.decode(String.self, forKey: .timezone)
        guard v == 2, timezone == "Asia/Shanghai" else { throw HostFailure.invalid("WidgetSnapshot v2") }
        termStart = try container.decodeIfPresent(String.self, forKey: .termStart)
            .flatMap { SchoolTime.parse($0 + "T00:00:00") }
        generatedAt = try container.decodeIfPresent(Date.self, forKey: .generatedAt)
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
        let horizon = generatedAt.map { calendar.date(byAdding: .day, value: 14, to: calendar.startOfDay(for: $0))! }
        let lastCourseDay = sessions.last.map { calendar.startOfDay(for: $0.end) } ?? today
        let through = max(today, horizon ?? lastCourseDay)
        var midnight = calendar.date(byAdding: .day, value: 1, to: today)!
        while midnight <= through {
            boundaries.insert(midnight)
            midnight = calendar.date(byAdding: .day, value: 1, to: midnight)!
        }
        if let termStart, termStart > date { boundaries.insert(termStart) }
        return [date] + boundaries.sorted()
    }
}

#if os(macOS)
let snapshotChangedNotification = Notification.Name(appID + ".snapshot-changed")
#endif
