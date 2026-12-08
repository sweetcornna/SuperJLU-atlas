import AppKit

@MainActor
final class DesktopApp: NSObject, NSApplicationDelegate {
    private var controller: DesktopController?
    private var lock: AppDataLock?
    private var pendingLinks: [URL] = []

    func applicationWillFinishLaunching(_ notification: Notification) {
        let root = appDataDirectory(test: BridgeTestMode.active)
        do {
            lock = try AppDataLock.acquire(root)
            if lock == nil {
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

    func applicationWillTerminate(_ notification: Notification) {
        controller?.clearSensitiveClipboard()
        lock?.release()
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
