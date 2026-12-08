import Foundation
import Network
import OSLog
import WebKit

private let startup = Logger(subsystem: appID, category: "startup")

@MainActor
final class WebShell: NSObject, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    let web: WKWebView
    let bridge: AppleHost

    private var revealed = false
    private var loggedLaunch = false
    private var pending: [(String, [String: Any])] = []
    private let monitor = NWPathMonitor()
    #if DEBUG
    private var testObservation: NSKeyValueObservation?
    #endif
    private let elapsed: () -> Double
    var placeholderChanged: ((Bool) -> Void)?
    var external: ((URL) -> Void)?

    init(bridge: AppleHost, directory: URL, elapsed: @escaping () -> Double) {
        self.bridge = bridge
        self.elapsed = elapsed
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(BundleScheme(directory: directory), forURLScheme: BundleScheme.scheme)
        #if DEBUG
        if let origin = DebugSchoolSimulator.origin {
            let literal = String(decoding: try! encodedJSON(origin.absoluteString), as: UTF8.self)
            config.userContentController.addUserScript(WKUserScript(
                source: "globalThis.__appleSchoolSimulator = \(literal)",
                injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
        }
        #endif
        web = WKWebView(frame: .zero, configuration: config)
        web.allowsBackForwardNavigationGestures = false
        super.init()
        web.navigationDelegate = self
        config.userContentController.addScriptMessageHandler(WeakHandler(self), contentWorld: .page, name: "superjlu")
        #if DEBUG
        if BridgeTestMode.active {
            testObservation = web.observe(\.title, options: [.new]) { web, _ in
                Task { @MainActor in
                    if let title = web.title, title.hasPrefix("Bridge complete:") {
                        BridgeTestMode.finished(title, web: web)
                    }
                }
            }
        }
        #endif
        web.load(URLRequest(url: URL(string: "superjlu-app://bundle/index.html")!))
        monitor.pathUpdateHandler = { [weak self] path in
            let kind: String
            if path.usesInterfaceType(.wifi) { kind = "wifi" }
            else if path.usesInterfaceType(.cellular) { kind = "cellular" }
            else if path.usesInterfaceType(.wiredEthernet) { kind = "ethernet" }
            else { kind = "other" }
            let online = path.status == .satisfied
            Task { @MainActor [weak self] in self?.event(["type": "network", "online": online, "kind": kind]) }
        }
        monitor.start(queue: DispatchQueue(label: appID + ".network-status"))
    }

    deinit { monitor.cancel() }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == BundleScheme.scheme, origin.host == BundleScheme.host,
              BundleScheme.owns(web.url) else {
            replyHandler(nil, "Untrusted bridge frame")
            return
        }
        Task {
            let reply = await bridge.reply(message.body)
            replyHandler(reply, nil)
        }
    }

    func ready() {
        guard !revealed else { return }
        revealed = true
        placeholderChanged?(false)
        if !loggedLaunch {
            loggedLaunch = true
            startup.notice("ui.ready elapsed_ms=\(self.elapsed(), privacy: .public)")
        }
        let events = pending
        pending.removeAll()
        for (name, payload) in events { dispatch(name, payload) }
        #if DEBUG
        if DebugSchoolSimulator.origin != nil,
           ProcessInfo.processInfo.arguments.contains("--school-simulator-e2e") {
            guard let script = Bundle.main.url(forResource: "sim-flow", withExtension: "js", subdirectory: "testpage"),
                  let source = try? String(contentsOf: script, encoding: .utf8) else { return }
            Task { @MainActor [web] in
                do {
                    let value = try await web.callAsyncJavaScript(source, arguments: [:], in: nil, contentWorld: .page)
                    startup.notice("Apple simulator flow \(String(describing: value), privacy: .public)")
                    BridgeTestMode.capture(web)
                } catch {
                    let detail = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
                    startup.error("Apple simulator flow failed: \(detail, privacy: .public)")
                }
            }
        }
        #endif
    }

    func event(_ payload: [String: Any]) { dispatch("superjlu:host-event", payload) }
    func safeArea(_ payload: [String: Any]) { dispatch("superjlu:safe-area", payload) }

    private func dispatch(_ name: String, _ payload: [String: Any]) {
        guard revealed else {
            // Initial network/appearance updates only need their latest values.
            if let type = payload["type"] as? String, ["network", "colorScheme", "pause", "resume"].contains(type) {
                pending.removeAll { $0.1["type"] as? String == type }
            }
            if name == "superjlu:safe-area" { pending.removeAll { $0.0 == name } }
            pending.append((name, payload))
            return
        }
        web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent(name, {detail: payload}))",
                                arguments: ["name": name, "payload": payload], in: nil, in: .page)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if revealed {
            revealed = false
            placeholderChanged?(true)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        if BundleScheme.owns(url), action.targetFrame != nil {
            decisionHandler(.allow)
        } else if action.targetFrame?.isMainFrame == false,
                  url?.absoluteString == "about:srcdoc" || url?.absoluteString == "about:blank"
                    || url?.scheme == "blob" && url?.absoluteString.hasPrefix("blob:superjlu-app://bundle/") == true {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            if ["http", "https"].contains(url?.scheme?.lowercased() ?? ""),
               let url, let link = try? externalURL(url.absoluteString) {
                external?(link)
            }
        }
    }
}

@MainActor
private final class WeakHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var shell: WebShell?

    init(_ shell: WebShell) { self.shell = shell }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let shell else { replyHandler(nil, "Web shell closed"); return }
        shell.userContentController(userContentController, didReceive: message, replyHandler: replyHandler)
    }
}

func appPageDirectory() -> URL {
    Bundle.main.resourceURL!.appendingPathComponent(BridgeTestMode.active ? "testpage" : "ui", isDirectory: true)
}

func rgb(_ hex: String) throws -> (Double, Double, Double) {
    guard hex.count == 7, hex.hasPrefix("#"), let value = UInt32(hex.dropFirst(), radix: 16) else {
        throw HostFailure.invalid("chrome background")
    }
    return (Double(value >> 16) / 255, Double((value >> 8) & 255) / 255, Double(value & 255) / 255)
}
