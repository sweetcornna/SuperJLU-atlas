import Foundation

#if DEBUG
enum DebugSchoolSimulator {
    static let origin: URL? = {
        guard let value = ProcessInfo.processInfo.environment["SUPERJLU_SCHOOL_SIMULATOR"],
              let parts = URLComponents(string: value), parts.scheme == "http", parts.host == "127.0.0.1",
              let port = parts.port, (1...65535).contains(port), parts.path.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil else { return nil }
        return parts.url
    }()
}
#endif
