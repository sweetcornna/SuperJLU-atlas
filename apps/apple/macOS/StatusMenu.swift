import AppKit
import OSLog
import SwiftUI

@MainActor
final class StatusMenu {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private unowned let target: DesktopController
    private var tick: Timer?

    init(target: DesktopController) { self.target = target }

    func refresh() {
        SnapshotStore(root: appDataDirectory(test: BridgeTestMode.active)).withAvailability { render($0.snapshot) }
    }

    private func render(_ snapshot: ScheduleSnapshot?) {
        #if DEBUG
        let started = ProcessInfo.processInfo.systemUptime
        #endif
        let now = Date()
        let next = snapshot?.currentOrNext(at: now)
        let today = snapshot?.today(at: now) ?? []
        let remaining = today.count { $0.end > now }
        NSApp.dockTile.badgeLabel = remaining > 0 ? String(remaining) : nil
        let caption = next.map { $0.start <= now ? WidgetWords["now"] : WidgetWords["next"] }
        let empty = WidgetWords.empty(snapshot, today: today, at: now)
        let symbol = NSImage(systemSymbolName: "calendar", accessibilityDescription: "SuperJLU")
        symbol?.isTemplate = true
        item.button?.image = symbol
        item.button?.imagePosition = .imageLeading
        item.button?.attributedTitle = NSAttributedString(
            string: next.map { String($0.title.prefix(18)) } ?? "",
            attributes: [.font: NSFont.menuBarFont(ofSize: SJType.Desktop.caption.size)]
        )
        item.button?.toolTip = next.map { "\(caption!) · \($0.title)" } ?? "SuperJLU · " + empty

        let menu = NSMenu()
        let summary = NSHostingView(rootView: NextClassSummary(label: caption, next: next, empty: empty))
        summary.frame.size = summary.fittingSize
        let heading = NSMenuItem()
        heading.view = summary
        menu.addItem(heading)
        menu.addItem(.separator())
        if !today.isEmpty {
            for session in today {
                let row = NSMenuItem()
                row.attributedTitle = NSAttributedString(
                    string: "\(session.start.formatted(WidgetWords.clock))  \(session.title)  \(session.place)",
                    attributes: [.font: NSFont.menuFont(ofSize: SJType.Desktop.callout.size)]
                )
                menu.addItem(row)
            }
            menu.addItem(.separator())
        }
        menu.addItem(target.commandItem("打开 SuperJLU", command: "open-tab:schedule"))
        menu.addItem(target.commandItem("同步", command: "sync"))
        menu.addItem(target.commandItem("设置…", command: "settings"))
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出 SuperJLU", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        item.menu = menu

        tick?.invalidate()
        let calendar = SchoolTime.calendar
        let midnight = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now))!
        let refreshAt = min(snapshot?.nodes(after: now).first ?? midnight, midnight)
        let timer = Timer(fire: refreshAt, interval: 0, repeats: false) { [weak self] _ in
            Task { @MainActor [weak self] in self?.refresh() }
        }
        RunLoop.main.add(timer, forMode: .common)
        tick = timer
        #if DEBUG
        if SimulatorAcceptance.active {
            let duration = (ProcessInfo.processInfo.systemUptime - started) * 1000
            Logger(subsystem: appID, category: "acceptance").notice(
                "Tray sessions=\(snapshot?.sessions.count ?? 0, privacy: .public) elapsed_ms=\(duration, privacy: .public)")
        }
        #endif
    }
}

private struct NextClassSummary: View {
    let label: String?
    let next: ScheduleSnapshot.Session?
    let empty: String

    var body: some View {
        VStack(alignment: .leading, spacing: SJSpace.s1) {
            if let next, let label {
                Text(label).font(SJType.Desktop.caption.font).foregroundStyle(SJColor.accent.color)
                Text(next.title).font(SJType.Desktop.title3.font).foregroundStyle(SJColor.ink.color).lineLimit(2)
                Text(next.start.formatted(WidgetWords.clock) + " · " + next.place)
                    .font(SJType.Desktop.callout.font).foregroundStyle(SJColor.ink2.color).lineLimit(1)
            } else {
                Text(empty).font(SJType.Desktop.body.font).foregroundStyle(SJColor.ink.color)
            }
        }
        .padding(SJSpace.s3)
        .frame(width: SJLayout.sidebar, alignment: .leading)
        .background(SJColor.surface.color, in: RoundedRectangle(cornerRadius: SJRadius.md))
        .padding(.horizontal, SJSpace.s1)
    }
}
