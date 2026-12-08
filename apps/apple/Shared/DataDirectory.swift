import Foundation

func appDataDirectory(test: Bool = false) -> URL {
    let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent(appID, isDirectory: true)
    if test { return root.appendingPathComponent("bridge-test", isDirectory: true) }
    #if DEBUG
    if let port = DebugSchoolSimulator.origin?.port {
        return root.appendingPathComponent("school-simulator-\(port)", isDirectory: true)
    }
    #endif
    return root
}

#if os(macOS)
struct AppDataLock {
    private let descriptor: Int32

    static func acquire(_ root: URL) throws -> Self? {
        try privateDirectory(root)
        let descriptor = Darwin.open(root.appendingPathComponent("app.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        if flock(descriptor, LOCK_EX | LOCK_NB) == 0 { return Self(descriptor: descriptor) }
        let failure = errno
        close(descriptor)
        if failure == EWOULDBLOCK { return nil }
        throw POSIXError(POSIXErrorCode(rawValue: failure) ?? .EIO)
    }

    func release() { close(descriptor) }
}
#endif
