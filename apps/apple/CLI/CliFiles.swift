import Foundation

enum CliFiles {
    static func read(_ path: String) throws -> Data {
        let file = try url(path)
        guard try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            throw HostFailure.invalid("input file")
        }
        return try Data(contentsOf: file)
    }

    static func write(_ path: String, text: String) throws {
        let file = try url(path)
        let manager = FileManager.default
        let home = manager.homeDirectoryForCurrentUser
        let protected = [
            manager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent(appID),
            LegacyStore.locate(home: home, environment: ProcessInfo.processInfo.environment),
            home.appendingPathComponent(".ssh"),
            home.appendingPathComponent("Library/Keychains")
        ]
        guard !protected.contains(where: { root in
            let directory = root.resolvingSymlinksInPath().path
            return file.path == directory || file.path.hasPrefix(directory + "/")
        }) else { throw HostFailure.invalid("output path") }
        do {
            guard try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                throw HostFailure.invalid("output file")
            }
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {}
        try Data(text.utf8).write(to: file, options: .atomic)
    }

    private static func url(_ path: String) throws -> URL {
        guard !path.isEmpty, !path.contains("\0") else { throw HostFailure.invalid("file path") }
        return URL(fileURLWithPath: (path as NSString).expandingTildeInPath).resolvingSymlinksInPath()
    }
}
