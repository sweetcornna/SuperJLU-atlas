import CoreGraphics
import Darwin
import Foundation
import ImageIO
import OSLog
import notify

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
    let http: HTTP
    weak var ui: (any HostUI)?
    var event: (([String: Any]) async throws -> Void)?
    var startupFailed: ((String, String?) -> Void)?
    private let bundle: Bundle
    private let snapshots: SnapshotStore
    private let testNotifications: Bool
    lazy var notifications = Notifications(store: store, test: testNotifications)
    private var storeObserver: Int32 = 0
    private var directoryObservers: [URL: (inode: ino_t, source: DispatchSourceFileSystemObject)] = [:]
    private var canReceiveReset = false
    private var deliveredReset: ResetNotice?
    private var observedClear: Int?
    #if os(macOS)
    private let legacy: LegacyStore
    #endif

    init(platform: String, store: DiskStore, bundle: Bundle = .main,
         snapshots: SnapshotStore, legacyRoot: URL? = nil, loopbackPort: Int? = nil,
         legacyKeys: Keychain? = nil, testNotifications: Bool = true) {
        self.platform = platform
        self.store = store
        self.bundle = bundle
        self.snapshots = snapshots
        self.testNotifications = testNotifications
        http = HTTP(loopbackPort: loopbackPort)
        #if os(macOS)
        legacy = legacyRoot.map { LegacyStore(root: $0, keys: legacyKeys ?? Keychain(service: "jlu-toolkit")) } ?? LegacyStore.userStore()
        #endif
        if platform != "headless" {
            notify_register_dispatch(store.changeNotification, &storeObserver, .main) { [weak self] _ in
                Task { @MainActor in await self?.storeDidChange() }
            }
            watchStoreDirectories()
        }
    }

    deinit {
        notify_cancel(storeObserver)
        for observer in directoryObservers.values { observer.source.cancel() }
    }

    private func watchStoreDirectories() {
        // Files are replaced inside store; the parent changes when store is created or isolated.
        var watched = Set<URL>()
        for target in [store.root, store.directory] {
            var path = target
            var info = stat()
            while stat(path.path, &info) != 0 {
                let parent = path.deletingLastPathComponent()
                if parent.path == path.path { break }
                path = parent
            }
            guard watched.insert(path).inserted, directoryObservers[path]?.inode != info.st_ino else { continue }
            directoryObservers.removeValue(forKey: path)?.source.cancel()
            let fd = open(path.path, O_EVTONLY | O_CLOEXEC)
            guard fd >= 0 else { continue }
            let source = DispatchSource.makeFileSystemObjectSource(
                fileDescriptor: fd, eventMask: [.write, .rename, .delete, .revoke], queue: .main)
            source.setEventHandler { [weak self] in
                Task { @MainActor in await self?.storeDidChange() }
            }
            source.setCancelHandler { close(fd) }
            directoryObservers[path] = (info.st_ino, source)
            source.resume()
        }
        for path in Set(directoryObservers.keys).subtracting(watched) {
            directoryObservers.removeValue(forKey: path)?.source.cancel()
        }
    }

    private func storeDidChange() async {
        watchStoreDirectories()
        do {
            var names = try await store.changedNames()
            let cleared = try await store.lastClearGeneration()
            let reset = cleared != observedClear
            observedClear = cleared
            if reset && !names.contains("core_state") {
                names.append("core_state")
                names.sort()
            }
            try await deliverReset()
            if !names.isEmpty { try await event?(["type": "storeChanged", "names": names]) }
            if reset, ui != nil { try await notifications.resumeSchedule() }
        } catch {
            Logger(subsystem: appID, category: "store").error("Could not read store changes")
        }
    }

    static func standard(platform: String, bundle: Bundle = .main, test: Bool = false) -> AppleHost {
        let root = appDataDirectory(test: test)
        let profile = root.lastPathComponent
        let service = profile == appID ? appID : appID + "." + profile
        #if os(iOS)
        let keys = Keychain(service: service)
        let snapshots = SnapshotStore(service: test ? service : SnapshotStore.widgetService)
        #else
        let executables = bundle.executableURL.map {
            [$0, bundle.bundleURL.appendingPathComponent("Contents/Helpers/superjlu")]
        } ?? []
        let keys = Keychain(service: service, trustedExecutables: executables)
        let snapshots = SnapshotStore(root: root)
        #endif
        let legacy = profile == appID ? nil : root.appendingPathComponent("legacy")
        let mcp = platform == "headless" && CommandLine.arguments.dropFirst().elementsEqual(["mcp"])
        let store = DiskStore(root: root, keys: keys, recoverOnRead: !mcp)
        return AppleHost(platform: platform, store: store, bundle: bundle, snapshots: snapshots,
                         legacyRoot: legacy, loopbackPort: test ? 18091 : nil, testNotifications: test)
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
        } catch let error as KeychainFailure {
            return ["id": id, "ok": false, "error": HostFailure("crypto", error.localizedDescription).json]
        } catch let error as CocoaError {
            let code = error.code == .fileReadNoSuchFile ? "not_found" : "io"
            return ["id": id, "ok": false, "error": HostFailure(code, error.localizedDescription).json]
        } catch {
            return ["id": id, "ok": false, "error": HostFailure("internal", error.localizedDescription).json]
        }
    }

    func call(_ op: String, _ values: [Any]) async throws -> Any {
        let result = try await perform(op, values)
        if op == "store.getVersioned", values.first as? String == "core_state" {
            canReceiveReset = store.recoverOnRead
        }
        if op == "ui.ready", platform != "headless" { try await store.expireQuarantine() }
        if op.hasPrefix("store.") || op == "ui.ready" { try await deliverReset() }
        return result
    }

    func pageStarting() {
        canReceiveReset = false
        deliveredReset = nil
    }

    private func deliverReset() async throws {
        guard canReceiveReset, let event, let reset = try await store.pendingReset(),
              canReceiveReset, reset != deliveredReset else { return }
        deliveredReset = reset
        do {
            try snapshots.clear()
            snapshotChanged()
            try await event(["type": "storageReset", "reason": reset.reason.rawValue])
        } catch {
            if deliveredReset == reset { deliveredReset = nil }
            throw error
        }
    }

    private func snapshotChanged() {
        #if os(macOS)
        DistributedNotificationCenter.default().postNotificationName(snapshotChangedNotification, object: nil,
                                                                      userInfo: nil, deliverImmediately: true)
        #else
        ui?.snapshotChanged()
        #endif
    }

    private func perform(_ op: String, _ values: [Any]) async throws -> Any {
        let args = Arguments(values: values)
        switch op {
        case "info":
            return info()
        case "http.request":
            return try await http.request(args.require(0))
        case "store.get", "prefs.get":
            return try await store.get(args.require(0), encrypted: op == "store.get")
        case "store.getVersioned":
            return try await store.getVersioned(args.require(0))
        case "store.compareAndSet":
            let expected: Int = try args.require(1)
            guard (0...9_007_199_254_740_991).contains(expected) else { throw HostFailure.invalid("store revision") }
            return try await store.compareAndSet(args.require(0), expected, args.require(2, Any.self)) as Any? ?? null
        case "store.set", "prefs.set":
            try await store.set(args.require(0), args.require(1, Any.self), encrypted: op == "store.set")
        case "store.delete":
            try await store.delete(args.require(0))
        case "store.list":
            return try await store.list()
        case "store.clearAll":
            if ui != nil {
                try await notifications.clearArchive(snapshots: snapshots)
            } else {
                try await store.clearAll(snapshots: snapshots)
            }
            snapshotChanged()
        #if os(macOS)
        case "legacy.list":
            return try await legacy.list()
        case "legacy.read":
            return try await legacy.read(args.require(0))
        #else
        case "legacy.list", "legacy.read":
            throw HostFailure.unsupported(op)
        #endif
        case "image.decodeGray":
            let options = args.optional(1, [String: Any].self)
            return try GrayImage.decode(args.require(0), mask: options?["mask"] as? String == "rgb-lt-50")
        case "widget.publish":
            let snapshot = try encodedJSON(args.require(0, [String: Any].self))
            do { _ = try ScheduleSnapshot.decode(snapshot) }
            catch { throw HostFailure.invalid("WidgetSnapshot v2") }
            try await store.publishSnapshot(snapshot, to: snapshots)
            snapshotChanged()
        case "ui.ready" where platform == "headless":
            break
        case "ui.failed":
            let phase: String = try args.require(0)
            guard ["host", "core-load", "init", "render"].contains(phase) else { throw HostFailure.invalid("startup phase") }
            startupFailed?(phase, args.optional(1))
        default:
            guard let ui else { throw HostFailure.unsupported(op) }
            return try await ui.perform(op, args)
        }
        return null
    }

    private func info() -> [String: Any] {
        let os = ProcessInfo.processInfo.operatingSystemVersion
        var capabilities = ui?.capabilities ?? []
        capabilities += ["widgets", "store-cas"]
        #if os(macOS)
        capabilities.append("legacy-import")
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
        var result = info.merging(appearance) { value, _ in value }
        if result["textScale"] == nil { result["textScale"] = 1 }
        return result
    }
}

enum GrayImage {
    static func decode(_ base64: String, mask: Bool = false) throws -> [String: Any] {
        guard let data = Data(base64Encoded: base64),
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(source) as String?,
              ["public.jpeg", "public.png"].contains(type),
              let metadata = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = metadata[kCGImagePropertyPixelWidth] as? Int, width > 0,
              let height = metadata[kCGImagePropertyPixelHeight] as? Int, height > 0 else {
            throw HostFailure.invalid("JPEG/PNG")
        }
        guard width <= 4_194_304 / height else { throw HostFailure("io", "Image exceeds 4 Mi pixels") }
        guard let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCache: false] as CFDictionary) else {
            throw HostFailure.invalid("JPEG/PNG")
        }
        let result: Data
        if mask {
            result = try type == "public.png" ? PNGMask.decode(data, width: image.width, height: image.height) : thresholdJPEG(image)
        } else {
            result = try grayscale(image)
        }
        return ["width": image.width, "height": image.height, "pixels": result.base64EncodedString()]
    }

    private static func grayscale(_ image: CGImage) throws -> Data {
        guard let context = CGContext(data: nil, width: image.width, height: image.height,
                                      bitsPerComponent: 8, bytesPerRow: image.width,
                                      space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGImageAlphaInfo.none.rawValue),
              let pixels = context.data else { throw HostFailure("io", "Could not allocate grayscale image") }
        context.setFillColor(gray: 1, alpha: 1)
        let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.fill(rect)
        context.draw(image, in: rect)
        return Data(bytes: pixels, count: image.width * image.height)
    }

    private static func thresholdJPEG(_ image: CGImage) throws -> Data {
        let space = CGColorSpaceCreateDeviceRGB()
        // Ignore the embedded profile for RGB JPEG samples.
        let source = image.colorSpace?.model == .rgb ? image.copy(colorSpace: space) ?? image : image
        let format = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        guard let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
            bytesPerRow: 4 * image.width, space: space, bitmapInfo: format), let bytes = context.data else {
            throw HostFailure("io", "Could not allocate RGB image")
        }
        context.setBlendMode(.copy)
        context.draw(source, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let count = image.width * image.height
        let rgba = bytes.bindMemory(to: UInt8.self, capacity: 4 * count)
        return Data((0..<count).map { index -> UInt8 in
            let offset = index * 4
            return max(rgba[offset], rgba[offset + 1], rgba[offset + 2]) < 50 ? 0 : 255
        })
    }
}
