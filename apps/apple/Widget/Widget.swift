import SwiftUI
import WidgetKit

struct ScheduleEntry: TimelineEntry {
    let date: Date
    let snapshot: ScheduleSnapshot?

    var next: ScheduleSnapshot.Session? { snapshot?.currentOrNext(at: date) }
    var today: [ScheduleSnapshot.Session] { snapshot?.today(at: date) ?? [] }
}

struct ScheduleProvider: TimelineProvider {
    func placeholder(in context: Context) -> ScheduleEntry {
        ScheduleEntry(date: .now, snapshot: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (ScheduleEntry) -> Void) {
        completion(ScheduleEntry(date: .now, snapshot: read()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ScheduleEntry>) -> Void) {
        let now = Date()
        let snapshot = read()
        let entries = (snapshot?.timelineDates(from: now) ?? [now]).map { ScheduleEntry(date: $0, snapshot: snapshot) }
        completion(Timeline(entries: entries, policy: .never))
    }

    private func read() -> ScheduleSnapshot? {
        ScheduleSnapshot.location().flatMap { ScheduleSnapshot.read(at: $0) }
    }
}

@main
struct SuperJLUWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "SuperJLUSchedule", provider: ScheduleProvider()) { entry in
            ScheduleWidgetView(entry: entry)
                .containerBackground(.background, for: .widget)
                .widgetURL(URL(string: "superjlu://tab/schedule"))
        }
        .configurationDisplayName("SuperJLU 课表")
        .description("查看今日课程与下一节课")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryInline])
    }
}
