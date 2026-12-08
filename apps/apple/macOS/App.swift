import AppKit

@MainActor
final class DesktopApp: NSObject, NSApplicationDelegate {
    private var controller: DesktopController?
    private var lock: Int32 = -1
    private var pendingLinks: [URL] = []

    func applicationWillFinishLaunching(_ notification: Notification) {
        let root = appDataDirectory(test: BridgeTestMode.active)
        do {
            try privateDirectory(root)
            lock = Darwin.open(root.appendingPathComponent("app.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
            guard lock >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
            if flock(lock, LOCK_EX | LOCK_NB) != 0 {
                guard errno == EWOULDBLOCK else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
                DistributedNotificationCenter.default().postNotificationName(.init(appID + ".activate"), object: nil)
                NSApplication.shared.terminate(nil)
                return
            }
        } catch {
            let alert = NSAlert(error: error)
            alert.runModal()
            NSApplication.shared.terminate(nil)
            return
        }
        controller = DesktopController()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let controller else { return }
        controller.installMenus()
        controller.showWindow()
        for url in pendingLinks { controller.deepLink(url) }
        pendingLinks.removeAll()
    }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

    func applicationDidBecomeActive(_ notification: Notification) { controller?.shell.event(["type": "resume"]) }
    func applicationDidResignActive(_ notification: Notification) { controller?.shell.event(["type": "pause"]) }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        controller?.showWindow()
        return false
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls where url.scheme == "superjlu" {
            if let controller { controller.deepLink(url) }
            else { pendingLinks.append(url) }
        }
    }
}
