import SwiftUI
import WidgetKit

struct ScheduleWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ScheduleEntry

    private var empty: String { entry.snapshot?.strings["noClasses"] ?? "暂无课程" }

    var body: some View {
        switch family {
        case .accessoryInline:
            Text(entry.next?.title ?? empty)
        case .accessoryRectangular, .systemSmall:
            VStack(alignment: .leading) {
                Text(entry.next?.title ?? empty).font(.headline).lineLimit(1)
                if let session = entry.next {
                    Text(session.start, format: clock).font(.caption)
                    Text(session.place).font(.caption).lineLimit(1)
                }
            }
        default:
            VStack(alignment: .leading) {
                Text("今日课程").font(.headline)
                if entry.today.isEmpty { Text(empty).font(.caption) }
                ForEach(Array(entry.today.prefix(family == .systemLarge ? 8 : 3))) { session in
                    HStack {
                        Text(session.start, format: clock).monospacedDigit()
                        Text(session.title).lineLimit(1)
                        Spacer()
                        Text(session.place).lineLimit(1)
                    }.font(.caption)
                }
                Spacer(minLength: 0)
            }
        }
    }

    private var clock: Date.FormatStyle {
        var style = Date.FormatStyle().hour(.twoDigits(amPM: .omitted)).minute(.twoDigits)
        style.timeZone = SchoolTime.zone
        return style
    }
}
