import OSLog
import SwiftUI
import WidgetKit

struct ScheduleEntry: TimelineEntry {
    let date: Date
    let snapshot: ScheduleSnapshot?

    var next: ScheduleSnapshot.Session? { snapshot?.currentOrNext(at: date) }
    var today: [ScheduleSnapshot.Session] { snapshot?.today(at: date) ?? [] }

    var nextLabel: String? {
        next.map { $0.start <= date ? WidgetWords["now"] : WidgetWords["next"] }
    }
}

struct ScheduleProvider: TimelineProvider {
    private let snapshots = SnapshotStore()

    func placeholder(in context: Context) -> ScheduleEntry {
        ScheduleEntry(date: .now, snapshot: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (ScheduleEntry) -> Void) {
        completion(ScheduleEntry(date: .now, snapshot: snapshots.read()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ScheduleEntry>) -> Void) {
        let started = ContinuousClock.now
        let now = Date()
        let snapshot = snapshots.read()
        let dates = snapshot?.timelineDates(from: now) ?? [now]
        let entries = dates.map { ScheduleEntry(date: $0, snapshot: snapshot) }
        let calendar = SchoolTime.calendar
        let reload = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: dates.last!))!
        let duration = started.duration(to: .now).components
        let millis = Double(duration.seconds) * 1_000 + Double(duration.attoseconds) / 1e15
        Logger(subsystem: appID, category: "widget").notice(
            "Timeline sessions=\(snapshot?.sessions.count ?? 0, privacy: .public) entries=\(entries.count, privacy: .public) elapsed_ms=\(millis, privacy: .public)"
        )
        completion(Timeline(entries: entries, policy: .after(reload)))
    }
}

@main
struct SuperJLUWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "SuperJLUSchedule", provider: ScheduleProvider()) { entry in
            ScheduleWidgetView(entry: entry)
                .containerBackground(SJColor.bg.color, for: .widget)
                .widgetURL(URL(string: "superjlu://tab/schedule"))
        }
        .configurationDisplayName("SuperJLU 课表")
        .description("查看今日课程与下一节课")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryInline, .accessoryCircular])
    }
}
