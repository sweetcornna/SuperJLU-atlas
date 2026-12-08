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
