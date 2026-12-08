#if os(macOS)
import Foundation

actor LegacyStore {
    private let resolveRoot: () -> URL
    private lazy var root = resolveRoot()
    private let readKey: () throws -> Data?
    private var keyResult: Result<Data, Error>?

    init(root: URL, keys: Keychain = Keychain(service: "jlu-toolkit")) {
        resolveRoot = { root.resolvingSymlinksInPath() }
        readKey = keys.read
    }

    init(root: URL, readKey: @escaping () throws -> Data?) {
        resolveRoot = { root.resolvingSymlinksInPath() }
        self.readKey = readKey
    }

    private init(resolveRoot: @escaping () -> URL) {
        self.resolveRoot = resolveRoot
        readKey = Keychain(service: "jlu-toolkit").read
    }

    static func userStore() -> LegacyStore {
        LegacyStore {
            locate(home: FileManager.default.homeDirectoryForCurrentUser, environment: ProcessInfo.processInfo.environment)
        }
    }

    static func locate(home: URL, environment: [String: String]) -> URL {
        if let override = environment["XDG_CONFIG_HOME"], !override.isEmpty {
            return URL(fileURLWithPath: override, isDirectory: true).appendingPathComponent("jlu-toolkit").resolvingSymlinksInPath()
        }
        let standard = home.appendingPathComponent(".config/jlu-toolkit").resolvingSymlinksInPath()
        let applicationSupport = home.appendingPathComponent("Library/Application Support/jlu-toolkit").resolvingSymlinksInPath()
        var isDirectory: ObjCBool = false
        if FileManager.default.fileExists(atPath: standard.path, isDirectory: &isDirectory), isDirectory.boolValue {
            return standard
        }
        if FileManager.default.fileExists(atPath: applicationSupport.path, isDirectory: &isDirectory), isDirectory.boolValue {
            return applicationSupport
        }
        return standard
    }

    func list() throws -> [String] {
        var paths: [String] = []
        try visit(root, prefix: "", paths: &paths)
        return paths.sorted()
    }

    func read(_ path: String) throws -> Any {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }),
              !path.contains("\0") else { throw HostFailure.invalid("legacy path") }
        var file = root
        var properties: URLResourceValues?
        for part in parts {
            file.appendPathComponent(String(part))
            properties = try fileProperties(file)
            guard let properties else { return null }
            guard properties.isSymbolicLink != true else {
                throw HostFailure.invalid("legacy symlink")
            }
        }
        guard properties?.isRegularFile == true,
              let data = try readIfPresent(file) else { return null }
        guard file.pathExtension == "enc" else { return data.base64EncodedString() }
        if keyResult == nil {
            keyResult = Result {
                guard let encoded = try readKey(), let key = Data(base64Encoded: encoded), key.count == 32 else {
                    throw HostFailure("crypto", "Legacy Keychain key is unavailable")
                }
                return key
            }
        }
        return try JLUT1.open(data, name: file.deletingPathExtension().lastPathComponent,
                              key: keyResult!.get()).base64EncodedString()
    }

    private func visit(_ directory: URL, prefix: String, paths: inout [String]) throws {
        let files: [URL]
        do {
            files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile { return }
        for file in files {
            let name = prefix + file.lastPathComponent
            guard let properties = try fileProperties(file), properties.isSymbolicLink != true else { continue }
            if properties.isDirectory == true { try visit(file, prefix: name + "/", paths: &paths) }
            if properties.isRegularFile == true { paths.append(name) }
        }
    }

    private func fileProperties(_ file: URL) throws -> URLResourceValues? {
        do { return try file.resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey, .isRegularFileKey]) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile { return nil }
    }
}
#endif
