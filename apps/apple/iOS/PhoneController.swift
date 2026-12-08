import SafariServices
import OSLog
import UIKit
import UniformTypeIdentifiers
import UserNotifications
import WebKit
import WidgetKit

@MainActor
final class PhoneController: UIViewController, HostUI, UIDocumentPickerDelegate {
    private let bridge = AppleHost.standard(platform: "ios", test: BridgeTestMode.active)
    lazy var shell = WebShell(bridge: bridge, directory: appPageDirectory(), elapsed: superjlu_launch_elapsed_ms)
    private let launchCover = UIView()
    private let startupError = UILabel()
    lazy var notifications = Notifications(store: bridge.store, test: BridgeTestMode.active)
    private var pickerReply: CheckedContinuation<URL?, Never>?
    private var resetNoticePending = false
    private var statusStyle: UIStatusBarStyle = .default
    private lazy var pasteboard = BridgeTestMode.active ? UIPasteboard.withUniqueName() : .general

    override var preferredStatusBarStyle: UIStatusBarStyle { statusStyle }

    var capabilities: [String] {
        ["notifications", "schedule-notifications", "file-pick", "share", "haptics"]
    }

    private var scheme: String { traitCollection.userInterfaceStyle == .dark ? "dark" : "light" }

    var appAppearance: [String: Any] {
        ["colorScheme": scheme, "reduceMotion": UIAccessibility.isReduceMotionEnabled, "safeArea": safeArea]
    }

    private var safeArea: [String: CGFloat] {
        let insets = view.safeAreaInsets
        return ["top": insets.top, "right": insets.right, "bottom": insets.bottom, "left": insets.left]
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        shell.bridge.ui = self
        shell.external = { url in UIApplication.shared.open(url) }
        shell.web.isOpaque = false
        shell.web.backgroundColor = .clear
        shell.web.scrollView.contentInsetAdjustmentBehavior = .never
        launchCover.backgroundColor = UIColor { traits in
            let color = SJColor.bg.resolve(dark: traits.userInterfaceStyle == .dark)
            return UIColor(red: color.red, green: color.green, blue: color.blue, alpha: color.alpha)
        }
        view.backgroundColor = launchCover.backgroundColor
        for layer in [shell.web, launchCover] {
            layer.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(layer)
            NSLayoutConstraint.activate([
                layer.topAnchor.constraint(equalTo: view.topAnchor), layer.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                layer.leadingAnchor.constraint(equalTo: view.leadingAnchor), layer.trailingAnchor.constraint(equalTo: view.trailingAnchor)
            ])
        }
        startupError.numberOfLines = 0
        startupError.textAlignment = .center
        startupError.backgroundColor = launchCover.backgroundColor
        startupError.isHidden = true
        startupError.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(startupError)
        NSLayoutConstraint.activate([
            startupError.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            startupError.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
            startupError.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20)
        ])
        shell.failureChanged = { [weak self] message in
            self?.startupError.text = message
            self?.startupError.isHidden = message == nil
        }
        shell.placeholderChanged = { [weak self] active in self?.launchCover.isHidden = !active }
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (controller: PhoneController, _: UITraitCollection) in
            controller.shell.event(["type": "colorScheme", "value": controller.scheme])
        }
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        shell.safeArea(safeArea)
    }

    func connectNotifications() {
        notifications.event = { [weak self] event in self?.shell.event(event) }
        notifications.connect()
    }

    func snapshotChanged() { WidgetCenter.shared.reloadAllTimelines() }

    func storageReset() {
        resetNoticePending = true
        shell.event(["type": "storageReset", "reason": "missingKey", "message": Self.resetMessage])
        showResetNotice()
    }

    private static let resetMessage = "本机数据无法解密，已重置，请重新登录"

    private func showResetNotice() {
        guard resetNoticePending, viewIfLoaded?.window != nil, presentedViewController == nil else { return }
        resetNoticePending = false
        let alert = UIAlertController(title: Self.resetMessage, message: nil, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default))
        present(alert, animated: true)
    }

    func resume() {
        showResetNotice()
        shell.event(["type": "resume"])
        Task {
            do { try await notifications.resumeSchedule() }
            catch { Logger(subsystem: appID, category: "reminders").info("Could not refill reminders: \(error.localizedDescription, privacy: .public)") }
        }
    }

    func perform(_ op: String, _ args: Arguments) async throws -> Any {
        switch op {
        case "open.url":
            let url = try externalURL(args.require(0))
            let options = args.optional(1, [String: Any].self)
            if options?["preferInApp"] as? Bool == true, ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                try requirePresenter()
                present(SFSafariViewController(url: url), animated: true)
            } else if !(await UIApplication.shared.open(url)) {
                throw HostFailure("io", "Could not open URL")
            }
        case "file.save":
            return try await share(ExportFile(args.require(0)))
        case "file.pick":
            return try await pick(FileSelection(args.require(0)))
        case "clipboard.write":
            let text: String = try args.require(0)
            let options = args.optional(1, [String: Any].self)
            if options?["sensitive"] as? Bool == true {
                let seconds = options?["expireSeconds"] as? Double ?? 60
                pasteboard.setItems([[UTType.utf8PlainText.identifier: text]],
                                             options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(seconds)])
            } else {
                pasteboard.string = text
            }
        case "clipboard.read": return pasteboard.string ?? ""
        case "clipboard.clear": pasteboard.items = []
        case "notify.permission": return try await notifications.permission(request: args.optional(0) ?? false)
        case "notify.schedule": return try await notifications.schedule(args.require(0))
        case "notify.show": try await notifications.show(Notice(args.require(0)))
        case "ui.setChrome":
            let values: [String: Any] = try args.require(0)
            guard let style = values["colorScheme"] as? String, ["light", "dark"].contains(style),
                  let background = values["background"] as? String else { throw HostFailure.invalid("chrome") }
            let (r, g, b) = try rgb(background)
            view.backgroundColor = UIColor(red: r, green: g, blue: b, alpha: 1)
            shell.web.overrideUserInterfaceStyle = style == "dark" ? .dark : .light
            switch values["statusBar"] as? String {
            case "light": statusStyle = .lightContent
            case "dark": statusStyle = .darkContent
            default: statusStyle = style == "dark" ? .lightContent : .darkContent
            }
            setNeedsStatusBarAppearanceUpdate()
        case "ui.haptic":
            try haptic(args.require(0))
        case "ui.setBadge":
            let count: Int = try args.require(0)
            try await notifications.badge(count)
        case "ui.ready":
            shell.ready()
            showResetNotice()
        case "ui.failed":
            shell.failed(args.optional(0) ?? "SuperJLU 启动失败")
        default:
            throw HostFailure.unsupported(op)
        }
        return null
    }

    private func requirePresenter() throws {
        guard view.window != nil && presentedViewController == nil else {
            throw HostFailure("cancelled", "A presentation is already active")
        }
    }

    private func share(_ file: ExportFile) async throws -> String {
        try requirePresenter()
        let cache = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try privateDirectory(cache)
        defer { try? FileManager.default.removeItem(at: cache) }
        let url = cache.appendingPathComponent(file.name)
        try file.data.write(to: url, options: .atomic)
        let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        activity.popoverPresentationController?.sourceView = view
        activity.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        return try await withCheckedThrowingContinuation { reply in
            activity.completionWithItemsHandler = { _, finished, _, error in
                if let error { reply.resume(throwing: error) }
                else { reply.resume(returning: finished ? "shared" : "cancelled") }
            }
            present(activity, animated: true) {
                if BridgeTestMode.automatic {
                    activity.completionWithItemsHandler = nil
                    activity.dismiss(animated: false) { reply.resume(returning: "cancelled") }
                }
            }
        }
    }

    private func pick(_ filter: FileSelection) async throws -> Any {
        try requirePresenter()
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: filter.types, asCopy: true)
        picker.delegate = self
        let selected: URL? = await withCheckedContinuation { reply in
            pickerReply = reply
            present(picker, animated: true) {
                if BridgeTestMode.automatic {
                    picker.dismiss(animated: false) { self.finishPicking(nil) }
                }
            }
        }
        guard let selected else { return null }
        return try filter.read(selected)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finishPicking(nil)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finishPicking(urls.first)
    }

    private func finishPicking(_ url: URL?) {
        let reply = pickerReply
        pickerReply = nil
        reply?.resume(returning: url)
    }

    private func haptic(_ kind: String) throws {
        switch kind {
        case "light": UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case "selection": UISelectionFeedbackGenerator().selectionChanged()
        case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
        default: throw HostFailure.invalid("haptic kind")
        }
    }
}
