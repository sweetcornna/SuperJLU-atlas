import Foundation
import Network
import OSLog
import WebKit

private let startup = Logger(subsystem: appID, category: "startup")

@MainActor
final class WebShell: NSObject, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    let web: WKWebView
    let bridge: AppleHost

    private var pageReady = false
    private var navigation: WKNavigation?
    private var readyDeadline: Task<Void, Never>?
    private let readyTimeout: Duration
    private var showingCover = true
    private var loggedLaunch = false
    private var pending: [(String, [String: Any])] = []
    private let monitor = NWPathMonitor()
    #if DEBUG
    private var testObservation: NSKeyValueObservation?
    #endif
    private let elapsed: () -> Double
    var placeholderChanged: ((Bool) -> Void)?
    var failureChanged: ((String?) -> Void)?
    var external: ((URL) -> Void)?

    init(bridge: AppleHost, directory: URL, elapsed: @escaping () -> Double,
         readyTimeout: Duration = .seconds(8)) {
        self.bridge = bridge
        self.elapsed = elapsed
        self.readyTimeout = readyTimeout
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
        if SimulatorAcceptance.active {
            config.userContentController.addUserScript(WKUserScript(
                source: SimulatorAcceptance.monitor, injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
        }
        #endif
        web = WKWebView(frame: .zero, configuration: config)
        web.allowsBackForwardNavigationGestures = false
        super.init()
        bridge.event = { [weak self] payload in
            guard let self else { return }
            if payload["type"] as? String == "storageReset" {
                // A store reply can discover a reset while core.init() is still awaiting that reply.
                _ = try await self.web.callAsyncJavaScript(
                    "window.dispatchEvent(new CustomEvent('superjlu:host-event', {detail: payload}))",
                    arguments: ["payload": payload], in: nil, contentWorld: .page)
            } else {
                self.event(payload)
            }
        }
        bridge.startupFailed = { [weak self] code, reason in self?.uiFailed(code: code, reason: reason) }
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
        loadPage()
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

    deinit {
        monitor.cancel()
        readyDeadline?.cancel()
    }

    func loadPage() {
        preparePage()
        navigation = web.load(URLRequest(url: URL(string: "superjlu-app://bundle/index.html")!))
    }

    private func preparePage() {
        readyDeadline?.cancel()
        pageReady = false
        bridge.pageStarting()
        failureChanged?(nil)
        setCover(true)
    }

    func ensurePage() {
        if navigation == nil, web.url == nil { loadPage() }
    }

    private func setCover(_ active: Bool) {
        guard showingCover != active else { return }
        showingCover = active
        placeholderChanged?(active)
    }

    func failed(_ message: String) {
        readyDeadline?.cancel()
        setCover(false)
        failureChanged?(message)
        startup.error("startup.error: \(message, privacy: .private)")
    }

    private func uiFailed(code: String, reason: String?) {
        readyDeadline?.cancel()
        setCover(false)
        failureChanged?(nil)
        let detail = reason.flatMap { $0.range(of: #"^[a-z][a-z0-9-]{0,31}$"#, options: .regularExpression) == nil ? nil : $0 }
        startup.error("ui.failed phase=\(code, privacy: .public) reason=\(detail ?? "-", privacy: .public)")
    }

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
        guard !pageReady else { return }
        pageReady = true
        readyDeadline?.cancel()
        failureChanged?(nil)
        setCover(false)
        let launchElapsed = elapsed()
        if !loggedLaunch {
            loggedLaunch = true
            startup.notice("ui.ready elapsed_ms=\(launchElapsed, privacy: .public)")
        }
        let events = pending
        pending.removeAll()
        for (name, payload) in events { dispatch(name, payload) }
        #if DEBUG
        if SimulatorAcceptance.active {
            Task { @MainActor [web] in await SimulatorAcceptance.run(web, elapsed: launchElapsed) }
        }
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
        guard pageReady else {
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

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadPage()
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        // location.reload() originates in the UI, so it has no WKNavigation from loadPage().
        if self.navigation !== navigation {
            preparePage()
            self.navigation = navigation
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard self.navigation === navigation else { return }
        self.navigation = nil
        guard !pageReady, showingCover else { return }
        readyDeadline = Task { [weak self, readyTimeout] in
            do { try await Task.sleep(for: readyTimeout) }
            catch { return }
            guard let self else { return }
            self.setCover(false)
            startup.error("startup.error: ui.ready timed out")
            let hasContent = try? await self.web.callAsyncJavaScript(
                "return Boolean(document.querySelector('#app')?.textContent.trim() || document.querySelector('main')?.textContent.trim())",
                arguments: [:], in: nil, contentWorld: .page
            ) as? Bool
            if hasContent != true, !self.pageReady, !self.showingCover {
                self.failureChanged?("SuperJLU 启动失败，请重新打开应用")
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        self.webView(webView, didFail: navigation, withError: error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard self.navigation === navigation else { return }
        self.navigation = nil
        failed("无法加载 SuperJLU，请重新打开应用")
    }

    nonisolated static func allowsSubframe(_ url: URL?) -> Bool {
        url?.absoluteString == "about:srcdoc" || url?.absoluteString == "about:blank"
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        if BundleScheme.owns(url), action.targetFrame?.isMainFrame == true {
            decisionHandler(.allow)
        } else if action.targetFrame?.isMainFrame == false, Self.allowsSubframe(url) {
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
