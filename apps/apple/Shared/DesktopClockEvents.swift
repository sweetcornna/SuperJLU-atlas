#if os(macOS)
import AppKit

@MainActor
enum DesktopClockEvents {
    static func observe(_ observer: Any, action: Selector, clock: NotificationCenter = .default,
                        workspace: NotificationCenter = NSWorkspace.shared.notificationCenter) {
        workspace.addObserver(observer, selector: action, name: NSWorkspace.didWakeNotification, object: nil)
        for name in [Notification.Name.NSSystemClockDidChange, .NSCalendarDayChanged] {
            clock.addObserver(observer, selector: action, name: name, object: nil)
        }
    }
}
#endif
