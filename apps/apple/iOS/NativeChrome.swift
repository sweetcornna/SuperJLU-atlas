import UIKit

/// 标签栏、菜单、提醒框交给 UIKit，外观跟随系统版本（iOS 26 起是 Liquid Glass）。内容仍在 WebView 里。
@MainActor
final class NativeChrome: NSObject, UITabBarDelegate {
    private unowned let owner: UIViewController
    private let command: (String) -> Void
    private var bar: UITabBar?
    private var dock: UIView?
    private var style = UIUserInterfaceStyle.unspecified

    init(owner: UIViewController, command: @escaping (String) -> Void) {
        self.owner = owner
        self.command = command
    }

    static var capabilities: [String] {
        var list: [String] = []
        if #available(iOS 26, *) { list.append("native-tabbar") }
        if #available(iOS 17.4, *) { list.append("native-menu") }
        return list
    }

    func use(_ style: UIUserInterfaceStyle) {
        self.style = style
        dock?.overrideUserInterfaceStyle = style
    }

    // MARK: 标签栏

    private static let symbols = ["schedule": "calendar", "grades": "chart.bar", "exams": "checklist", "academic": "graduationcap",
                                  "rooms": "door.left.hand.closed", "notices": "bell", "more": "square.grid.2x2"]

    /// 返回标签栏上缘到屏幕底边的高度，界面据此给内容让位。
    func setTabBar(_ state: [String: Any], above content: UIView) throws -> [String: Any] {
        guard #available(iOS 26, *) else { throw HostFailure.unsupported("ui.setTabBar") }
        guard let items = state["items"] as? [[String: Any]], let active = state["active"] as? String else { throw HostFailure.invalid("tab bar") }
        let hidden = state["hidden"] as? Bool ?? false
        let bar = self.bar ?? install(above: content)
        let ids = items.compactMap { $0["id"] as? String }
        if (bar.items ?? []).map(\.accessibilityIdentifier) != ids {
            bar.items = items.map { item in
                let id = item["id"] as? String ?? "", name = Self.symbols[id] ?? "circle"
                let tab = UITabBarItem(title: item["label"] as? String, image: UIImage(systemName: name),
                                       selectedImage: UIImage(systemName: name + ".fill") ?? UIImage(systemName: name))
                tab.accessibilityIdentifier = id
                return tab
            }
        }
        for (tab, item) in zip(bar.items ?? [], items) { tab.badgeValue = item["badge"] as? Bool == true ? "" : nil }
        bar.selectedItem = bar.items?.first { $0.accessibilityIdentifier == active }
        show(!hidden)
        owner.view.layoutIfNeeded()
        return ["inset": owner.view.bounds.maxY - (dock?.frame.minY ?? owner.view.bounds.maxY)]
    }

    private func show(_ visible: Bool) {
        guard let dock, dock.isUserInteractionEnabled != visible else { return }
        dock.isUserInteractionEnabled = visible
        dock.accessibilityElementsHidden = !visible
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2, delay: 0, options: .beginFromCurrentState) {
            dock.alpha = visible ? 1 : 0
        }
    }

    @available(iOS 26, *)
    private func install(above content: UIView) -> UITabBar {
        let bar = UITabBar()
        bar.delegate = self
        bar.tintColor = .label
        var look = UIButton.Configuration.glass()
        look.image = UIImage(systemName: "magnifyingglass", withConfiguration: UIImage.SymbolConfiguration(pointSize: 19, weight: .medium))
        look.baseForegroundColor = .label
        look.cornerStyle = .capsule
        let search = UIButton(configuration: look, primaryAction: UIAction { [weak self] _ in self?.command("search") })
        search.accessibilityLabel = "搜索"
        let dock = UIView()
        dock.overrideUserInterfaceStyle = style
        dock.alpha = 0
        dock.isUserInteractionEnabled = false
        for child in [bar, search] {
            child.translatesAutoresizingMaskIntoConstraints = false
            dock.addSubview(child)
        }
        dock.translatesAutoresizingMaskIntoConstraints = false
        owner.view.insertSubview(dock, aboveSubview: content)
        let safe = owner.view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            dock.leadingAnchor.constraint(equalTo: owner.view.leadingAnchor), dock.trailingAnchor.constraint(equalTo: owner.view.trailingAnchor),
            dock.bottomAnchor.constraint(equalTo: owner.view.bottomAnchor),
            bar.topAnchor.constraint(equalTo: dock.topAnchor), bar.bottomAnchor.constraint(equalTo: dock.bottomAnchor),
            bar.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            search.leadingAnchor.constraint(equalTo: bar.trailingAnchor),
            search.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -20),
            search.widthAnchor.constraint(equalToConstant: 62), search.heightAnchor.constraint(equalToConstant: 62),
            search.topAnchor.constraint(equalTo: bar.topAnchor)
        ])
        self.bar = bar
        self.dock = dock
        return bar
    }

    func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
        if let id = item.accessibilityIdentifier { command("open-tab:" + id) }
    }

    // MARK: 菜单

    /// 在页面按钮的位置放一个看不见的按钮，由它弹出系统下拉菜单。返回选中的下标，没选返回 null。
    func menu(_ spec: [String: Any], over content: UIView) async throws -> Any {
        guard #available(iOS 17.4, *) else { throw HostFailure.unsupported("ui.menu") }
        guard let rect = spec["anchor"] as? [String: Double], let items = spec["items"] as? [[String: Any]], !items.isEmpty else { throw HostFailure.invalid("menu") }
        let anchor = MenuAnchor(frame: CGRect(x: rect["x"] ?? 0, y: rect["y"] ?? 0, width: rect["width"] ?? 0, height: rect["height"] ?? 0))
        anchor.overrideUserInterfaceStyle = style
        anchor.showsMenuAsPrimaryAction = true
        anchor.isAccessibilityElement = false
        content.addSubview(anchor)
        defer { anchor.removeFromSuperview() }
        let picked: Int? = await withCheckedContinuation { reply in
            var pending: CheckedContinuation<Int?, Never>? = reply
            let finish = { (value: Int?) in pending?.resume(returning: value); pending = nil }
            anchor.menu = UIMenu(options: items.contains { $0["checked"] != nil } ? .singleSelection : [], children: items.enumerated().map { index, item in
                let action = UIAction(title: item["label"] as? String ?? "", subtitle: item["hint"] as? String,
                                      image: (item["icon"] as? String).flatMap { NativeSymbols.menu[$0] }.flatMap { UIImage(systemName: $0) }) { _ in finish(index) }
                if item["checked"] as? Bool == true { action.state = .on }
                if item["danger"] as? Bool == true { action.attributes.insert(.destructive) }
                if item["disabled"] as? Bool == true { action.attributes.insert(.disabled) }
                return action
            })
            anchor.ended = { finish(nil) }
            anchor.performPrimaryAction()
        }
        return picked ?? null
    }

    // MARK: 提醒框

    func confirm(_ spec: [String: Any]) async throws -> Bool {
        guard let title = spec["title"] as? String, let yes = spec["confirm"] as? String, let no = spec["cancel"] as? String else { throw HostFailure.invalid("confirm") }
        let danger = spec["danger"] as? Bool == true
        return await withCheckedContinuation { reply in
            let alert = UIAlertController(title: title, message: spec["message"] as? String, preferredStyle: .alert)
            alert.overrideUserInterfaceStyle = style
            alert.addAction(UIAlertAction(title: no, style: .cancel) { _ in reply.resume(returning: false) })
            let action = UIAlertAction(title: yes, style: danger ? .destructive : .default) { _ in reply.resume(returning: true) }
            alert.addAction(action)
            if !danger { alert.preferredAction = action }
            owner.present(alert, animated: true)
        }
    }
}

private final class MenuAnchor: UIButton {
    var ended: (() -> Void)?

    override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration,
                                         animator: (any UIContextMenuInteractionAnimating)?) {
        super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
        // 选中项的回调可能晚于这里：等收起动画结束再按“没选”处理
        if let animator { animator.addCompletion { [weak self] in self?.ended?() } } else { ended?() }
    }
}
