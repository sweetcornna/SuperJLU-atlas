import UIKit
import WebKit

@main
@MainActor
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private var controller: PhoneController?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let controller = PhoneController()
        self.controller = controller
        let window = UIWindow(frame: UIScreen.main.bounds)
        self.window = window
        window.rootViewController = controller
        window.makeKeyAndVisible()
        return true
    }

    func applicationDidBecomeActive(_ application: UIApplication) { controller?.shell.event(["type": "resume"]) }

    func applicationWillResignActive(_ application: UIApplication) { controller?.shell.event(["type": "pause"]) }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        guard url.scheme == "superjlu" else { return false }
        controller?.shell.event(["type": "deepLink", "url": url.absoluteString])
        return true
    }
}
