import Foundation
#if DEBUG
import OSLog
import WebKit
#if os(macOS)
import AppKit
#endif
#endif

enum BridgeTestMode {
    static var active: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("--bridge-test")
        #else
        false
        #endif
    }

    static var automatic: Bool {
        #if DEBUG
        active && ProcessInfo.processInfo.arguments.contains("--automatic")
        #else
        false
        #endif
    }

    #if DEBUG
    @MainActor
    static func finished(_ title: String, web: WKWebView) {
        Logger(subsystem: appID, category: "bridge-test").notice("\(title, privacy: .public)")
        capture(web)
    }

    @MainActor
    static func capture(_ web: WKWebView) {
        #if os(macOS)
        guard let path = ProcessInfo.processInfo.environment["SUPERJLU_TEST_CAPTURE"] else { return }
        web.takeSnapshot(with: nil) { image, _ in
            guard let tiff = image?.tiffRepresentation,
                  let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return }
            try? png.write(to: URL(fileURLWithPath: path), options: .atomic)
        }
        #endif
    }
    #endif
}
