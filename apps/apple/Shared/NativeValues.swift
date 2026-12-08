import Foundation
import UniformTypeIdentifiers

func externalURL(_ value: String) throws -> URL {
    guard let url = URL(string: value), let scheme = url.scheme?.lowercased(),
          ["https", "http", "mailto", "tel"].contains(scheme),
          url.user == nil, url.password == nil,
          !["http", "https"].contains(scheme) || url.host != nil
    else { throw HostFailure.invalid("external URL") }
    #if DEBUG
    if let origin = DebugSchoolSimulator.origin, url.host != origin.host || url.port != origin.port {
        throw HostFailure.invalid("external URL in school simulator mode")
    }
    #endif
    return url
}

struct ExportFile {
    let name: String
    let data: Data

    init(_ values: [String: Any]) throws {
        guard let name = values["name"] as? String, !name.isEmpty,
              !name.contains("/"), !name.contains("\0"), name != ".", name != "..",
              let value = values["data"] as? String, let data = Data(base64Encoded: value)
        else { throw HostFailure.invalid("export file") }
        self.name = name
        self.data = data
    }
}

struct FileSelection {
    let types: [UTType]
    let maxBytes: Int

    init(_ values: [String: Any]) throws {
        guard let accept = values["accept"] as? [String], let max = values["maxBytes"] as? Int, max > 0
        else { throw HostFailure.invalid("file filter") }
        types = accept.isEmpty || accept.contains("*/*") ? [.data] : accept.compactMap {
            switch $0 {
            case "image/*": return .image
            case "text/*": return .text
            case "audio/*": return .audio
            case "video/*": return .movie
            default:
                if $0.contains("/") { return UTType(mimeType: $0) }
                if $0.hasPrefix(".") { return UTType(filenameExtension: String($0.dropFirst())) }
                return UTType($0)
            }
        }
        guard !types.isEmpty else { throw HostFailure.invalid("file type") }
        maxBytes = max
    }

    func read(_ url: URL) throws -> [String: String] {
        let granted = url.startAccessingSecurityScopedResource()
        defer { if granted { url.stopAccessingSecurityScopedResource() } }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let size = try handle.seekToEnd()
        guard size <= UInt64(maxBytes) else { throw HostFailure.invalid("file size") }
        try handle.seek(toOffset: 0)
        let data = try handle.read(upToCount: Int(size)) ?? Data()
        return ["name": url.lastPathComponent, "data": data.base64EncodedString()]
    }
}
