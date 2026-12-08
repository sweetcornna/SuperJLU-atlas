import SwiftUI
import WidgetKit

struct ScheduleWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ScheduleEntry

    private var empty: String { WidgetWords.empty(entry.snapshot, today: entry.today, at: entry.date) }

    var body: some View {
        switch family {
        case .accessoryInline:
            if let next = entry.next {
                Label(next.title + " " + next.start.formatted(WidgetWords.clock), systemImage: "calendar")
            } else {
                Label(empty, systemImage: "calendar")
            }
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: SJSpace.s0_5) {
                Text(entry.nextLabel ?? WidgetWords["today"]).font(SJType.Mobile.caption.font).widgetAccentable()
                Text(entry.next?.title ?? empty).font(SJType.Mobile.subhead.font).lineLimit(1)
                if let next = entry.next {
                    Text(next.start.formatted(WidgetWords.clock) + " " + next.place)
                        .font(SJType.Mobile.caption.font).lineLimit(1)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: SJSpace.s0_5) {
                    Image(systemName: "calendar").font(SJType.Mobile.subhead.font).widgetAccentable()
                    if let next = entry.next {
                        Text(next.start, format: WidgetWords.clock).font(SJType.Mobile.caption.font).monospacedDigit()
                    } else {
                        Text(entry.snapshot?.isExpired(at: entry.date) == true ? "待更新" : "无课")
                            .font(SJType.Mobile.caption.font)
                    }
                }
            }.accessibilityLabel(entry.next?.title ?? empty)
        case .systemSmall:
            VStack(alignment: .leading, spacing: SJSpace.s2) {
                header(entry.nextLabel ?? WidgetWords["today"])
                Spacer(minLength: SJSpace.s0)
                if let next = entry.next {
                    VStack(alignment: .leading, spacing: SJSpace.s1) {
                        Text(next.title).font(SJType.Mobile.title3.font).lineLimit(2)
                        Text(next.start.formatted(WidgetWords.clock) + "–" + next.end.formatted(WidgetWords.clock))
                            .font(SJType.Mobile.footnote.font).monospacedDigit()
                        Text(next.place).font(SJType.Mobile.caption.font).lineLimit(1)
                    }
                    .foregroundStyle(SJColor.ink.color)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(SJSpace.s2)
                    .background(WidgetWords.courseColor(next).bg.color, in: RoundedRectangle(cornerRadius: SJRadius.md))
                } else {
                    emptyState
                }
            }
        default:
            VStack(alignment: .leading, spacing: SJSpace.s2) {
                header(WidgetWords["today"])
                if entry.today.isEmpty {
                    emptyState
                } else {
                    ForEach(Array(entry.today.prefix(family == .systemLarge ? 7 : 3))) { row($0) }
                }
                Spacer(minLength: SJSpace.s0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func header(_ title: String) -> some View {
        HStack {
            Text(title).font(SJType.Mobile.title3.font).foregroundStyle(SJColor.ink.color)
            Spacer(minLength: SJSpace.s1)
            Text(entry.date, format: WidgetWords.date).font(SJType.Mobile.caption.font).foregroundStyle(SJColor.ink3.color)
        }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: SJSpace.s1) {
            Text(empty).font(SJType.Mobile.subhead.font).foregroundStyle(SJColor.ink.color)
            if entry.snapshot?.termStart == nil {
                Text(WidgetWords["empty"]).font(SJType.Mobile.caption.font).foregroundStyle(SJColor.ink3.color)
            }
        }
    }

    private func row(_ session: ScheduleSnapshot.Session) -> some View {
        let colors = WidgetWords.courseColor(session)
        return HStack(spacing: SJSpace.s2) {
            RoundedRectangle(cornerRadius: SJRadius.xs).fill(colors.bar.color).frame(width: SJSpace.s0_5)
            Text(session.start, format: WidgetWords.clock).font(SJType.Mobile.caption.font).monospacedDigit()
            Text(session.title).font(SJType.Mobile.subhead.font).lineLimit(1)
            Spacer(minLength: SJSpace.s0)
            Text(session.place).font(SJType.Mobile.caption.font).lineLimit(1)
        }
        .foregroundStyle(colors.ink.color)
        .padding(SJSpace.s1)
        .background(colors.bg.color, in: RoundedRectangle(cornerRadius: SJRadius.sm))
    }
}
