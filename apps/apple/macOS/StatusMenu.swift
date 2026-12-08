import AppKit

@MainActor
final class StatusMenu {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private unowned let target: DesktopController
    private var tick: Timer?

    init(target: DesktopController) { self.target = target }

    func refresh() {
        let now = Date()
        let path = appDataDirectory(test: BridgeTestMode.active).appendingPathComponent("widget-snapshot.json")
        let snapshot = ScheduleSnapshot.read(at: path)
        let next = snapshot?.currentOrNext(at: now)
        let today = snapshot?.today(at: now) ?? []
        item.button?.title = next.map { "SuperJLU · " + $0.title } ?? "SuperJLU"

        let menu = NSMenu()
        menu.addItem(target.commandItem("打开 SuperJLU", command: "open-tab:schedule"))
        menu.addItem(target.commandItem("同步", command: "sync"))
        menu.addItem(.separator())
        let time = DateFormatter()
        time.locale = Locale(identifier: "zh_CN")
        time.timeZone = SchoolTime.zone
        time.dateFormat = "M/d HH:mm"
        if let next { menu.addItem(NSMenuItem(title: "\(next.start <= now ? "上课中" : "下一节") · \(time.string(from: next.start)) \(next.title)", action: nil, keyEquivalent: "")) }
        menu.addItem(NSMenuItem(title: "今日课程", action: nil, keyEquivalent: ""))
        for session in today {
            menu.addItem(NSMenuItem(title: "\(time.string(from: session.start))  \(session.title)  \(session.place)", action: nil, keyEquivalent: ""))
        }
        if today.isEmpty { menu.addItem(NSMenuItem(title: "暂无课程", action: nil, keyEquivalent: "")) }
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
    }
}
