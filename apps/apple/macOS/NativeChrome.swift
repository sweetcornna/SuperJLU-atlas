import AppKit

/// 窗口里交给 AppKit 的部分：标题栏与侧栏材质（macOS 26 起是 Liquid Glass）、菜单、提醒框、拖动窗口。内容仍在 WebView 里。
@MainActor
final class NativeChrome: NSObject {
    private let window: NSWindow
    private var side: NSView?
    private var sideWidth: NSLayoutConstraint?
    private var inset: CGFloat = 0
    private var mouseDown: NSEvent?
    private var picked: Int?

    init(window: NSWindow) {
        self.window = window
        super.init()
        // 内容延伸到标题栏下面；空工具栏让红绿灯落在 52pt 高的一行里（SJLayout.titleBar）
        window.styleMask.insert(.fullSizeContentView)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.toolbar = NSToolbar()
        window.toolbarStyle = .unified
        NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
            self?.mouseDown = event
            return event
        }
    }

    /// 侧栏材质铺在透明的 WebView 下面，宽度与界面的侧栏一致（窄窗口收成图标栏）。
    func installSidebar(in content: NSView) {
        let side: NSView
        if #available(macOS 26, *) {
            let glass = NSGlassEffectView()
            glass.cornerRadius = 18
            side = glass
            inset = 8
        } else {
            let material = NSVisualEffectView()
            material.material = .sidebar
            material.blendingMode = .behindWindow
            side = material
        }
        side.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(side)
        let width = side.widthAnchor.constraint(equalToConstant: 0)
        sideWidth = width
        self.side = side
        NSLayoutConstraint.activate([
            width, side.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: inset),
            side.topAnchor.constraint(equalTo: content.topAnchor, constant: inset),
            side.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -inset)
        ])
        resized()
    }

    /// 侧栏顶上、红绿灯右边那一条没有控件：直接交给系统拖动，不经过页面。
    func installDragStrip(in content: NSView) {
        guard let side else { return }
        let strip = DragStrip()
        strip.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(strip)
        NSLayoutConstraint.activate([
            strip.topAnchor.constraint(equalTo: content.topAnchor), strip.heightAnchor.constraint(equalToConstant: 48),
            strip.leadingAnchor.constraint(equalTo: content.leadingAnchor), strip.trailingAnchor.constraint(equalTo: side.trailingAnchor)
        ])
    }

    func resized() {
        // 900 与 92 同界面的 sidebarCompact、platform/macos.css：收成图标栏时也要容得下红绿灯
        let width = window.contentLayoutRect.width < 900 ? 92 : SJLayout.sidebar
        sideWidth?.constant = CGFloat(width) - 2 * inset
    }

    /// 页面占满了标题栏的位置，空白处按下时由页面请求拖动；双击按系统设置缩放或最小化。
    func drag(_ kind: String) {
        if kind == "zoom" {
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
            case "Minimize": window.performMiniaturize(nil)
            case "None": break
            default: window.performZoom(nil)
            }
        } else if let mouseDown, NSEvent.pressedMouseButtons & 1 == 1 {
            window.performDrag(with: mouseDown)
        }
    }

    func menu(_ spec: [String: Any], in web: NSView) throws -> Any {
        guard let rect = spec["anchor"] as? [String: Double], let items = spec["items"] as? [[String: Any]], !items.isEmpty else { throw HostFailure.invalid("menu") }
        let menu = NSMenu()
        menu.autoenablesItems = false
        for (index, item) in items.enumerated() {
            let entry = NSMenuItem(title: item["label"] as? String ?? "", action: #selector(pick), keyEquivalent: "")
            entry.target = self
            entry.tag = index
            entry.state = item["checked"] as? Bool == true ? .on : .off
            entry.isEnabled = item["disabled"] as? Bool != true
            entry.image = (item["icon"] as? String).flatMap { NativeSymbols.menu[$0] }.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }
            if let hint = item["hint"] as? String {
                // “⌘R”“N”是快捷键，其余（日期、数量）放在右侧
                if let key = hint.last, key.isASCII, key.isUppercase, hint.count == 1 || hint == "⌘\(key)" {
                    entry.keyEquivalent = key.lowercased()
                    entry.keyEquivalentModifierMask = hint.count == 1 ? [] : .command
                } else if #available(macOS 14, *) {
                    entry.badge = NSMenuItemBadge(string: hint)
                }
            }
            menu.addItem(entry)
        }
        let anchor = CGRect(x: rect["x"] ?? 0, y: rect["y"] ?? 0, width: rect["width"] ?? 0, height: rect["height"] ?? 0)
        let x = anchor.midX > web.bounds.midX ? anchor.maxX - menu.size.width : anchor.minX
        picked = nil
        menu.popUp(positioning: nil, at: NSPoint(x: x, y: web.isFlipped ? anchor.maxY + 6 : web.bounds.height - anchor.maxY - 6), in: web)
        return picked ?? null
    }

    @objc private func pick(_ item: NSMenuItem) { picked = item.tag }

    func confirm(_ spec: [String: Any]) async throws -> Bool {
        guard let title = spec["title"] as? String, let yes = spec["confirm"] as? String, let no = spec["cancel"] as? String else { throw HostFailure.invalid("confirm") }
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = spec["message"] as? String ?? ""
        let confirm = alert.addButton(withTitle: yes)
        alert.addButton(withTitle: no).keyEquivalent = "\u{1b}"
        if spec["danger"] as? Bool == true {
            confirm.hasDestructiveAction = true
            confirm.keyEquivalent = ""
        }
        return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
    }
}

private final class DragStrip: NSView {
    override var mouseDownCanMoveWindow: Bool { true }

    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 { window?.performZoom(nil) } else { window?.performDrag(with: event) }
    }
}
