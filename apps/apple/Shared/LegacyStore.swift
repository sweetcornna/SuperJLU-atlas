#if os(macOS)
import Foundation

struct LegacyStore {
    let root: URL
    var keys = Keychain(service: "jlu-toolkit")

    static func userStore() -> Self {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let override = ProcessInfo.processInfo.environment["XDG_CONFIG_HOME"]
        let config = override.flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0, isDirectory: true) }
            ?? home.appendingPathComponent(".config")
        return .init(root: config.appendingPathComponent("jlu-toolkit").resolvingSymlinksInPath())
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
        for part in parts {
            file.appendPathComponent(String(part))
            guard let attributes = try attributes(file) else { return null }
            guard attributes[.type] as? FileAttributeType != .typeSymbolicLink else {
                throw HostFailure.invalid("legacy symlink")
            }
        }
        guard try attributes(file)?[.type] as? FileAttributeType == .typeRegular,
              let data = try readIfPresent(file) else { return null }
        guard file.pathExtension == "enc" else { return data.base64EncodedString() }
        guard let encoded = try keys.read(), let key = Data(base64Encoded: encoded) else {
            throw HostFailure("crypto", "Legacy Keychain key is unavailable")
        }
        return try JLUT1.open(data, name: file.deletingPathExtension().lastPathComponent, key: key).base64EncodedString()
    }

    private func visit(_ directory: URL, prefix: String, paths: inout [String]) throws {
        let files: [URL]
        do {
            files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile { return }
        for file in files {
            let name = prefix + file.lastPathComponent
            switch try attributes(file)?[.type] as? FileAttributeType {
            case .typeDirectory: try visit(file, prefix: name + "/", paths: &paths)
            case .typeRegular: paths.append(name)
            default: break
            }
        }
    }

    private func attributes(_ file: URL) throws -> [FileAttributeKey: Any]? {
        do { return try FileManager.default.attributesOfItem(atPath: file.path) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile { return nil }
    }
}
#endif
