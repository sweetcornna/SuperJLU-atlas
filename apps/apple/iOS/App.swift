import UIKit

@main
@MainActor
final class AppDelegate: UIResponder, UIApplicationDelegate {
    private(set) var controller: PhoneController!

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        controller = PhoneController()
        controller.maintainSnapshot()
        controller.connectNotifications()
        controller.notifications.registerBackgroundRefresh()
        return true
    }

    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        controller?.maintainSnapshot()
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "SuperJLU", sessionRole: session.role)
        configuration.delegateClass = PhoneSceneDelegate.self
        return configuration
    }
}

@MainActor
final class PhoneSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private weak var controller: PhoneController?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene,
              let delegate = UIApplication.shared.delegate as? AppDelegate else { return }
        let controller = delegate.controller!
        self.controller = controller
        let window = UIWindow(windowScene: windowScene)
        self.window = window
        window.rootViewController = controller
        window.makeKeyAndVisible()
        forward(options.urlContexts)
    }

    func sceneWillEnterForeground(_ scene: UIScene) { controller?.shell.ensurePage() }

    func sceneDidBecomeActive(_ scene: UIScene) { controller?.resume() }
    func sceneWillResignActive(_ scene: UIScene) { controller?.shell.event(["type": "pause"]) }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) { forward(contexts) }

    private func forward(_ contexts: Set<UIOpenURLContext>) {
        for item in contexts where item.url.scheme == "superjlu" {
            controller?.shell.event(["type": "deepLink", "url": item.url.absoluteString])
        }
    }
}
