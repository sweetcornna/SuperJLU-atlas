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
    let archiveGeneration: Int?
    let archiveCleanup: String?
    let termStart: Date?
    let generatedAt: Date?
    let termBoundary: Date?
    let expiresAt: Date?
    let sessions: [Session]
    let strings: [String: String]
    let theme: [String: [String: String]]

    private enum CodingKeys: String, CodingKey {
        case v, timezone, termStart, generatedAt, sessions, strings, theme, termBoundary, coveredThrough
        case archiveGeneration, archiveCleanup
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        v = try container.decode(Int.self, forKey: .v)
        archiveGeneration = try container.decodeIfPresent(Int.self, forKey: .archiveGeneration)
        archiveCleanup = try container.decodeIfPresent(String.self, forKey: .archiveCleanup)
        timezone = try container.decode(String.self, forKey: .timezone)
        guard v == 2, timezone == "Asia/Shanghai" else { throw HostFailure.invalid("WidgetSnapshot v2") }
        let calendar = SchoolTime.calendar
        func timestamp(_ value: String) -> Date? {
            SchoolTime.parse(value.count == 10 ? value + "T00:00:00" : value)
        }
        termStart = try container.decodeIfPresent(String.self, forKey: .termStart).flatMap(timestamp)
        let boundary = try container.decodeIfPresent(String.self, forKey: .termBoundary).flatMap(timestamp)
        termBoundary = boundary
        generatedAt = try container.decodeIfPresent(Date.self, forKey: .generatedAt)
        let covered = try container.decodeIfPresent(String.self, forKey: .coveredThrough)
        let explicitEnd = covered.flatMap { value in
            timestamp(value).flatMap { value.count == 10 ? calendar.date(byAdding: .day, value: 1, to: $0) : $0 }
        }
        expiresAt = explicitEnd.map { end in boundary.map { min($0, end) } ?? end }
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

    func isExpired(at date: Date) -> Bool { expiresAt.map { date >= $0 } ?? true }

    private func canShowSessions(at date: Date) -> Bool {
        (expiresAt ?? termBoundary).map { date < $0 } ?? true
    }

    func currentOrNext(at date: Date) -> Session? {
        guard canShowSessions(at: date) else { return nil }
        return sessions.first { $0.end > date && canShowSessions(at: $0.start) }
    }

    func today(at date: Date) -> [Session] {
        guard canShowSessions(at: date) else { return [] }
        let day = SchoolTime.calendar.startOfDay(for: date)
        let end = SchoolTime.calendar.date(byAdding: .day, value: 1, to: day)!
        return sessions.filter { $0.start < end && $0.end > day }
    }

    func nodes(after date: Date) -> [Date] {
        var dates = Set(sessions.flatMap { [$0.start, $0.end] }.filter { $0 > date && canShowSessions(at: $0) })
        if let end = expiresAt ?? termBoundary, end > date { dates.insert(end) }
        return dates.sorted()
    }

    func timelineDates(from date: Date) -> [Date] {
        let calendar = SchoolTime.calendar
        var boundaries = Set(nodes(after: date))
        let today = calendar.startOfDay(for: date)
        let lastCourseDay = sessions.last.map { calendar.startOfDay(for: $0.end) } ?? today
        let through = expiresAt ?? lastCourseDay
        var midnight = calendar.date(byAdding: .day, value: 1, to: today)!
        while midnight <= through {
            boundaries.insert(midnight)
            midnight = calendar.date(byAdding: .day, value: 1, to: midnight)!
        }
        if let termStart, termStart > date, canShowSessions(at: termStart) { boundaries.insert(termStart) }
        return [date] + boundaries.sorted()
    }
}

#if os(macOS)
let snapshotChangedNotification = Notification.Name(appID + ".snapshot-changed")
#endif
