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
    private let snapshots = try? SnapshotStore.shared()

    func placeholder(in context: Context) -> ScheduleEntry {
        ScheduleEntry(date: .now, snapshot: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (ScheduleEntry) -> Void) {
        guard let snapshots else { return completion(placeholder(in: context)) }
        snapshots.withAvailability { completion(ScheduleEntry(date: .now, snapshot: $0.snapshot)) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ScheduleEntry>) -> Void) {
        let started = ProcessInfo.processInfo.systemUptime
        let now = Date()
        guard let snapshots else {
            return completion(Timeline(entries: [placeholder(in: context)], policy: .after(now.addingTimeInterval(900))))
        }
        snapshots.withAvailability { availability in
            let snapshot = availability.snapshot
            let dates = snapshot?.timelineDates(from: now) ?? [now]
            let entries = dates.map { ScheduleEntry(date: $0, snapshot: snapshot) }
            let calendar = SchoolTime.calendar
            let reload = availability.retry(at: now) ?? calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: dates.last!))!
            completion(Timeline(entries: entries, policy: .after(reload)))
            let millis = (ProcessInfo.processInfo.systemUptime - started) * 1000
            Logger(subsystem: appID, category: "widget").notice(
                "Timeline sessions=\(snapshot?.sessions.count ?? 0, privacy: .public) entries=\(entries.count, privacy: .public) elapsed_ms=\(millis, privacy: .public)"
            )
        }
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
