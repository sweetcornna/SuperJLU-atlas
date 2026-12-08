import AppKit

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = DesktopApp()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    withExtendedLifetime(delegate) { app.run() }
}
