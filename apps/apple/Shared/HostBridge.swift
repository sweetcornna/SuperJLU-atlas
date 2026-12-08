import CoreGraphics
import Foundation
import ImageIO
import OSLog

@MainActor
protocol HostUI: AnyObject {
    var capabilities: [String] { get }
    var appAppearance: [String: Any] { get }
    func perform(_ operation: String, _ args: Arguments) async throws -> Any
    func snapshotChanged()
}

@MainActor
final class AppleHost {
    let platform: String
    let store: DiskStore
    let http = HTTP()
    weak var ui: (any HostUI)?
    private let bundle: Bundle
    private let snapshotURL: () -> URL?
    #if os(macOS)
    private let legacy: LegacyStore
    #endif

    init(platform: String, store: DiskStore, bundle: Bundle = .main,
         snapshotURL: @escaping () -> URL? = ScheduleSnapshot.location, legacyRoot: URL? = nil) {
        self.platform = platform
        self.store = store
        self.bundle = bundle
        self.snapshotURL = snapshotURL
        #if os(macOS)
        legacy = legacyRoot.map { LegacyStore(root: $0) } ?? LegacyStore.userStore()
        #endif
    }

    static func standard(platform: String, bundle: Bundle = .main, test: Bool = false) -> AppleHost {
        let service = test ? appID + ".bridge-test" : appID
        let root = appDataDirectory(test: test)
        #if os(iOS)
        let keys = Keychain(service: service, accessGroup: appGroup)
        let snapshot = ScheduleSnapshot.location
        #else
        let executables = bundle.executableURL.map {
            [$0, bundle.bundleURL.appendingPathComponent("Contents/Helpers/superjlu")]
        } ?? []
        let keys = Keychain(service: service, trustedExecutables: executables)
        let snapshot: () -> URL? = { root.appendingPathComponent("widget-snapshot.json") }
        #endif
        return AppleHost(platform: platform, store: DiskStore(root: root, keys: keys), bundle: bundle, snapshotURL: snapshot)
    }

    func reply(_ message: Any) async -> [String: Any] {
        let payload = message as? [String: Any]
        let id = payload?["id"] ?? null
        do {
            guard id is String || id is NSNumber, let op = payload?["op"] as? String,
                  let args = payload?["args"] as? [Any] else { throw HostFailure.invalid("bridge envelope") }
            return ["id": id, "ok": true, "result": try await call(op, args)]
        } catch let error as HostFailure {
            return ["id": id, "ok": false, "error": error.json]
        } catch let error as CocoaError {
            let code = error.code == .fileReadNoSuchFile ? "not_found" : "io"
            return ["id": id, "ok": false, "error": HostFailure(code, error.localizedDescription).json]
        } catch {
            return ["id": id, "ok": false, "error": HostFailure("internal", error.localizedDescription).json]
        }
    }

    func call(_ op: String, _ values: [Any]) async throws -> Any {
        let args = Arguments(values: values)
        switch op {
        case "info":
            return info()
        case "http.request":
            return try await http.request(args.require(0))
        case "store.get", "prefs.get":
            return try await store.get(args.require(0), encrypted: op == "store.get")
        case "store.set", "prefs.set":
            try await store.set(args.require(0), args.require(1, Any.self), encrypted: op == "store.set")
        case "store.delete":
            try await store.delete(args.require(0))
        case "store.list":
            return try await store.list()
        #if os(macOS)
        case "legacy.list":
            return try legacy.list()
        case "legacy.read":
            return try legacy.read(args.require(0))
        #else
        case "legacy.list", "legacy.read":
            throw HostFailure.unsupported(op)
        #endif
        case "image.decodeGray":
            return try GrayImage.decode(args.require(0))
        case "widget.publish":
            let snapshot = try encodedJSON(args.require(0, [String: Any].self))
            guard let url = snapshotURL() else { throw HostFailure.unsupported(op) }
            do { _ = try ScheduleSnapshot.decode(snapshot) }
            catch { throw HostFailure.invalid("WidgetSnapshot v2") }
            try privateDirectory(url.deletingLastPathComponent())
            try snapshot.write(to: url, options: .atomic)
            #if os(macOS)
            DistributedNotificationCenter.default().postNotificationName(snapshotChangedNotification, object: nil,
                                                                          userInfo: nil, deliverImmediately: true)
            #else
            ui?.snapshotChanged()
            #endif
        case "ui.ready" where platform == "headless":
            break
        default:
            guard let ui else { throw HostFailure.unsupported(op) }
            return try await ui.perform(op, args)
        }
        return null
    }

    private func info() -> [String: Any] {
        let os = ProcessInfo.processInfo.operatingSystemVersion
        var capabilities = ui?.capabilities ?? []
        #if os(macOS)
        capabilities.append("legacy-import")
        #else
        if snapshotURL() != nil { capabilities.append("widgets") }
        #endif
        #if DEBUG
        let debug = true
        #else
        let debug = false
        #endif
        let info: [String: Any] = [
            "platform": platform, "osVersion": "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)",
            "appVersion": bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "2.0.0",
            "build": bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1",
            "locale": Locale.current.identifier, "capabilities": capabilities, "debug": debug
        ]
        let appearance: [String: Any] = ui?.appAppearance ?? [
            "colorScheme": "light", "reduceMotion": false, "safeArea": ["top": 0, "right": 0, "bottom": 0, "left": 0]
        ]
        return info.merging(appearance) { value, _ in value }
    }
}

enum GrayImage {
    static func decode(_ base64: String) throws -> [String: Any] {
        guard let data = Data(base64Encoded: base64),
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(source) as String?,
              ["public.jpeg", "public.png"].contains(type),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
            throw HostFailure.invalid("JPEG/PNG")
        }
        guard let context = CGContext(data: nil, width: image.width, height: image.height,
                                      bitsPerComponent: 8, bytesPerRow: image.width,
                                      space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGImageAlphaInfo.none.rawValue),
              let pixels = context.data else { throw HostFailure("io", "Could not allocate grayscale image") }
        context.setFillColor(gray: 1, alpha: 1)
        let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.fill(rect)
        context.draw(image, in: rect)
        return ["width": image.width, "height": image.height,
                "pixels": Data(bytes: pixels, count: image.width * image.height).base64EncodedString()]
    }
}
