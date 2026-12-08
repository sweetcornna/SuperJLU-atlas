import Foundation
import UniformTypeIdentifiers
import WebKit

@MainActor
final class BundleScheme: NSObject, WKURLSchemeHandler {
    static let scheme = "superjlu-app"
    static let host = "bundle"
    nonisolated static let policy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        + "img-src 'self' blob: data:; frame-src about:; object-src 'none'; base-uri 'none'; form-action 'none'"
    let directory: URL

    init(directory: URL) {
        self.directory = directory.resolvingSymlinksInPath()
    }

    static func owns(_ url: URL?) -> Bool {
        url?.scheme == scheme && url?.host == host && url?.port == nil
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, Self.owns(url), task.request.httpMethod == "GET" else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let path = url.path == "/" ? "/index.html" : url.path
        let file = directory.appendingPathComponent(String(path.dropFirst())).resolvingSymlinksInPath()
        guard file.path.hasPrefix(directory.path + "/"),
              let data = try? Data(contentsOf: file) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let mime: String
        switch file.pathExtension {
        case "js", "mjs": mime = "text/javascript"
        case "css": mime = "text/css"
        case "json", "map": mime = "application/json"
        default: mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": mime,
            "Content-Length": String(data.count),
            "Content-Security-Policy": Self.policy,
            "Access-Control-Allow-Origin": "superjlu-app://bundle",
            "X-Content-Type-Options": "nosniff"
        ])!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}
