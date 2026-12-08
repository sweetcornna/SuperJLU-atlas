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

    static func decode(_ data: Data) throws -> Self {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let timestamp = try decoder.singleValueContainer().decode(String.self)
            guard let date = SchoolTime.parse(timestamp) else { throw HostFailure.invalid("snapshot date") }
            return date
        }
        let snapshot = try decoder.decode(Self.self, from: data)
        guard snapshot.v == 2, snapshot.timezone == "Asia/Shanghai",
              snapshot.sessions.allSatisfy({ $0.start < $0.end }) else {
            throw HostFailure.invalid("WidgetSnapshot v2")
        }
        return snapshot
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

    static func location() -> URL? {
        #if os(iOS)
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("widget-snapshot.json")
        #else
        hostDataDirectory().appendingPathComponent("widget-snapshot.json")
        #endif
    }
}

#if os(macOS)
let snapshotChangedNotification = Notification.Name(appID + ".snapshot-changed")
#endif
