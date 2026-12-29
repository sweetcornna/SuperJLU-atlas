import AppKit
import WebKit

@MainActor
final class DesktopController: NSObject, HostUI, NSWindowDelegate {
    let shell = WebShell(bridge: .standard(platform: "macos", test: BridgeTestMode.active), directory: appPageDirectory(),
                         elapsed: superjlu_launch_elapsed_ms)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 980, height: 690),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    private lazy var chrome = NativeChrome(window: window)
    private let launchCover = NSView()
    private var notifications: Notifications { shell.bridge.notifications }
    private lazy var status = StatusMenu(target: self)
    private var appearanceObservation: NSKeyValueObservation?
    private lazy var clipboard = DesktopClipboard(BridgeTestMode.active ? NSPasteboard.withUniqueName() : .general)
    private let startupError = NSTextField(wrappingLabelWithString: "")

    var capabilities: [String] { ["tray", "menu-bar", "notifications", "schedule-notifications", "file-save", "file-pick", "native-menu", "native-sidebar"] }

    private var scheme: String {
        NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? "dark" : "light"
    }

    var appAppearance: [String: Any] {
        ["colorScheme": scheme, "reduceMotion": NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, "safeArea": safeArea]
    }

    private var safeArea: [String: CGFloat] {
        let insets = window.contentView?.safeAreaInsets ?? NSEdgeInsets()
        // 标题栏那一行由界面的 titleBar 令牌让出来，这里不重复计算
        return ["top": 0, "right": insets.right, "bottom": insets.bottom, "left": insets.left]
    }

    override init() {
        super.init()
        shell.bridge.ui = self
        shell.external = { NSWorkspace.shared.open($0) }
        notifications.event = { [weak self] event in
            self?.showWindow()
            self?.shell.event(event)
        }
        notifications.connect()
        window.title = "SuperJLU"
        _ = chrome
        window.contentMinSize = NSSize(width: SJLayout.windowMinWidth, height: SJLayout.windowMinHeight)
        window.center()
        let frameName = NSWindow.FrameAutosaveName("SuperJLU")
        _ = window.setFrameUsingName(frameName)
        window.setFrameAutosaveName(frameName)
        window.isReleasedWhenClosed = false
        window.delegate = self
        let content = NSView()
        window.contentView = content
        launchCover.wantsLayer = true
        applyLaunchColor()
        shell.web.underPageBackgroundColor = .clear
        chrome.installSidebar(in: content)
        // 侧栏区域透出下面的系统材质；内容区由页面自己铺底色
        if shell.web.responds(to: NSSelectorFromString("_setDrawsBackground:")) { shell.web.setValue(false, forKey: "drawsBackground") }
        for child in [shell.web, launchCover] {
            child.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(child)
            NSLayoutConstraint.activate([
                child.topAnchor.constraint(equalTo: content.topAnchor), child.bottomAnchor.constraint(equalTo: content.bottomAnchor),
                child.leadingAnchor.constraint(equalTo: content.leadingAnchor), child.trailingAnchor.constraint(equalTo: content.trailingAnchor)
            ])
        }
        chrome.installDragStrip(in: content)
        startupError.alignment = .center
        startupError.drawsBackground = true
        startupError.backgroundColor = .windowBackgroundColor
        startupError.isHidden = true
        startupError.translatesAutoresizingMaskIntoConstraints = false
        window.contentView!.addSubview(startupError)
        NSLayoutConstraint.activate([
            startupError.centerYAnchor.constraint(equalTo: window.contentView!.centerYAnchor),
            startupError.leadingAnchor.constraint(equalTo: window.contentView!.leadingAnchor, constant: 20),
            startupError.trailingAnchor.constraint(equalTo: window.contentView!.trailingAnchor, constant: -20)
        ])
        shell.failureChanged = { [weak self] message in
            self?.startupError.stringValue = message ?? ""
            self?.startupError.isHidden = message == nil
        }
        shell.placeholderChanged = { [weak self] active in self?.launchCover.isHidden = !active }
        appearanceObservation = NSApp.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.applyLaunchColor()
                self.shell.event(["type": "colorScheme", "value": self.scheme])
            }
        }
        let distributed = DistributedNotificationCenter.default()
        distributed.addObserver(self, selector: #selector(refreshStatus), name: snapshotChangedNotification, object: nil)
        DesktopClockEvents.observe(self, action: #selector(refreshAfterSystemChange))
    }

    private func applyLaunchColor() {
        let color = SJColor.bg.resolve(dark: scheme == "dark")
        launchCover.layer?.backgroundColor = NSColor(
            srgbRed: color.red, green: color.green, blue: color.blue, alpha: color.alpha
        ).cgColor
    }

    func windowDidResize(_ notification: Notification) {
        chrome.resized()
        shell.safeArea(safeArea)
    }
    func windowDidChangeScreen(_ notification: Notification) { shell.safeArea(safeArea) }

    func showWindow() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func deepLink(_ url: URL) {
        showWindow()
        shell.event(["type": "deepLink", "url": url.absoluteString])
    }

    @objc private func refreshStatus() { status.refresh() }

    func perform(_ op: String, _ args: Arguments) async throws -> Any {
        switch op {
        case "open.url":
            guard NSWorkspace.shared.open(try externalURL(args.require(0))) else {
                throw HostFailure("io", "Could not open URL")
            }
        case "file.save":
            guard window.attachedSheet == nil else { return "cancelled" }
            let file = try ExportFile(args.require(0))
            let panel = NSSavePanel()
            panel.nameFieldStringValue = file.name
            if BridgeTestMode.automatic { DispatchQueue.main.async { panel.cancel(nil) } }
            guard await panel.beginSheetModal(for: window) == .OK, let url = panel.url else { return "cancelled" }
            try file.data.write(to: url, options: .atomic)
            return "saved"
        case "file.pick":
            guard window.attachedSheet == nil else { return null }
            let filter = try FileSelection(args.require(0))
            let panel = NSOpenPanel()
            panel.allowedContentTypes = filter.types
            if BridgeTestMode.automatic { DispatchQueue.main.async { panel.cancel(nil) } }
            guard await panel.beginSheetModal(for: window) == .OK, let url = panel.url else { return null }
            return try filter.read(url)
        case "clipboard.write":
            let options: [String: Any] = args.optional(1) ?? [:]
            try clipboard.write(args.require(0), sensitive: options["sensitive"] as? Bool == true,
                                seconds: options["expireSeconds"] as? Double ?? 60)
        case "clipboard.read": return clipboard.board.string(forType: .string) ?? ""
        case "clipboard.clear": clipboard.clear()
        case "notify.permission": return try await notifications.permission(request: args.optional(0) ?? false)
        case "notify.show": try await notifications.show(Notice(args.require(0)))
        case "ui.setChrome":
            let values: [String: Any] = try args.require(0)
            guard let scheme = values["colorScheme"] as? String, ["light", "dark"].contains(scheme),
                  let background = values["background"] as? String else { throw HostFailure.invalid("chrome") }
            let (r, g, b) = try rgb(background)
            window.appearance = NSAppearance(named: scheme == "dark" ? .darkAqua : .aqua)
            window.backgroundColor = NSColor(srgbRed: r, green: g, blue: b, alpha: 1)
        case "ui.menu": return try chrome.menu(args.require(0), in: shell.web)
        case "ui.confirm":
            guard window.attachedSheet == nil else { throw HostFailure("cancelled", "A sheet is already open") }
            return try await chrome.confirm(args.require(0))
        case "ui.dragWindow": chrome.drag(args.optional(0) ?? "move")
        case "ui.setBadge":
            // The schedule owns the Dock badge on macOS.
            let _: Int = try args.require(0)
        case "ui.ready": shell.ready()
        default: throw HostFailure.unsupported(op)
        }
        return null
    }

    func clearSensitiveClipboard() { clipboard.clearSensitive() }

    @objc func refreshAfterSystemChange() {
        status.refresh()
        Task { try await notifications.resumeSchedule() }
    }

    @objc func menuCommand(_ item: NSMenuItem) {
        showWindow()
        if let name = item.representedObject as? String { shell.event(["type": "command", "name": name]) }
    }

    @objc private func requestKeychainAccess() {
        showWindow()
        Task {
            let alert = NSAlert()
            do {
                try await shell.bridge.store.requestKeychainAccess()
                alert.messageText = "已访问 Mac 钥匙串"
                alert.informativeText = "请重试刚才的操作。若停在启动失败页，请点「重新启动」。如果只允许了一次，下次访问时可能仍需授权。"
            } catch {
                alert.messageText = "未能访问 Mac 钥匙串"
                alert.informativeText = "请在「钥匙串访问」中确认登录钥匙串已解锁，并检查 SuperJLU 的访问权限。原有数据已保留。"
            }
            await alert.beginSheetModal(for: window)
        }
    }

    func commandItem(_ title: String, command: String, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: #selector(menuCommand), keyEquivalent: key)
        item.representedObject = command
        item.target = self
        return item
    }

    func installMenus() {
        let bar = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            let menu = NSMenu(title: title)
            item.submenu = menu
            bar.addItem(item)
            return menu
        }

        let app = submenu("SuperJLU")
        app.addItem(withTitle: "关于 SuperJLU", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(commandItem("设置…", command: "settings", key: ","))
        app.addItem(withTitle: "允许访问钥匙串…", action: #selector(requestKeychainAccess), keyEquivalent: "").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 SuperJLU", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 SuperJLU", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let edit = submenu("编辑")
        for (title, selector, key) in [
            ("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"),
            ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")
        ] { edit.addItem(withTitle: title, action: Selector(selector), keyEquivalent: key) }

        let tabs = submenu("导航")
        let pages = [("课表", "schedule"), ("成绩", "grades"), ("考试", "exams"), ("学业", "academic"),
                     ("教室", "rooms"), ("通知", "notices"), ("更多", "more")]
        for (index, page) in pages.enumerated() {
            tabs.addItem(commandItem(page.0, command: "open-tab:" + page.1, key: String(index + 1)))
        }
        tabs.addItem(.separator())
        tabs.addItem(commandItem("同步", command: "sync", key: "r"))
        let windows = submenu("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = bar
        refreshAfterSystemChange()
    }
}
