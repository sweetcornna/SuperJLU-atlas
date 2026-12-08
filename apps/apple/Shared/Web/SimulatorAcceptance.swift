#if DEBUG
import Darwin
import Foundation
import OSLog
import WebKit
#if os(iOS)
import UIKit
#else
import AppKit
#endif

@MainActor
enum SimulatorAcceptance {
    static var active: Bool {
        DebugSchoolSimulator.origin != nil && ProcessInfo.processInfo.arguments.contains("--school-simulator-acceptance")
    }

    static let monitor = """
        (() => {
            const errors = [];
            globalThis.__appleAcceptanceErrors = errors;
            const previous = console.error;
            console.error = (...args) => { errors.push(args.map(String).join(' ')); previous.apply(console, args); };
            window.addEventListener('error', e => errors.push(e.message ?? e.target?.src ?? e.target?.href ?? 'resource error'), true);
            window.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
            window.addEventListener('securitypolicyviolation', e => errors.push(e.violatedDirective + ' ' + e.blockedURI));
        })();
        """

    static func run(_ web: WKWebView, elapsed: Double) async {
        let logger = Logger(subsystem: appID, category: "acceptance")
        let env = ProcessInfo.processInfo.environment
        let folder = env["SUPERJLU_ACCEPTANCE_OUTPUT"].map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("acceptance")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let script = Bundle.main.url(forResource: "acceptance", withExtension: "js", subdirectory: "testpage")!
            _ = try await evaluate(web, String(contentsOf: script, encoding: .utf8))
            guard var result = try await evaluate(web, "return await __appleAcceptance.exercise()") as? [String: Any] else {
                throw HostFailure("io", "Missing UI acceptance data")
            }
            result["startupMs"] = elapsed
            result["physicalFootprintBytes"] = footprint()
            if env["SUPERJLU_ACCEPTANCE_SHOTS"] == "1" {
                _ = try await evaluate(web, "await __appleAcceptance.settled()")
                for theme in ["light", "dark"] {
                    _ = try await evaluate(web, "await __appleAcceptance.theme(theme)", ["theme": theme])
                    for tab in ["schedule", "grades", "exams", "academic", "rooms", "notices", "more"] {
                        _ = try await evaluate(web, "await __appleAcceptance.tab(tab)", ["tab": tab])
                        try await capture(web, folder.appendingPathComponent("\(theme)-\(tab).png"))
                    }
                }
            }
            result["widgetPublishMs"] = try await evaluate(web, "return await __appleAcceptance.refreshWidget()")
            result["webAudit"] = try await evaluate(web, """
                const local = ['superjlu-app://bundle/', 'data:', 'blob:', 'about:'];
                return { errors: __appleAcceptanceErrors, external: performance.getEntriesByType('resource')
                    .map(item => item.name).filter(name => !local.some(prefix => name.startsWith(prefix))) };
                """)
            let report = try encodedJSON(result)
            try report.write(to: folder.appendingPathComponent("report.json"), options: .atomic)
            logger.notice("Apple UI acceptance \(String(decoding: report, as: UTF8.self), privacy: .public)")
        } catch {
            let detail = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
            try? Data(detail.utf8).write(to: folder.appendingPathComponent("error.txt"), options: .atomic)
            logger.error("Apple UI acceptance failed: \(detail, privacy: .public)")
        }
    }

    private static func evaluate(_ web: WKWebView, _ code: String, _ values: [String: Any] = [:]) async throws -> Any? {
        try await web.callAsyncJavaScript(code, arguments: values, in: nil, contentWorld: .page)
    }

    private static func capture(_ web: WKWebView, _ file: URL) async throws {
        let configuration = WKSnapshotConfiguration()
        configuration.afterScreenUpdates = false
        let image = try await web.takeSnapshot(configuration: configuration)
        #if os(iOS)
        let data = image.pngData()
        #else
        let data = image.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:))?.representation(using: .png, properties: [:])
        #endif
        guard let data else { throw HostFailure("io", "Could not encode WKWebView screenshot") }
        try data.write(to: file, options: .atomic)
    }

    private static func footprint() -> UInt64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let status = withUnsafeMutablePointer(to: &info) { info in
            info.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return status == KERN_SUCCESS ? info.phys_footprint : 0
    }
}
#endif
