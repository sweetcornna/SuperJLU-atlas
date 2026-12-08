import Foundation

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class HTTP {
    private let session: URLSession

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCredentialStorage = nil
        session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    func request(_ values: [String: Any]) async throws -> [String: Any] {
        let request = try WireRequest(values)
        let start = ProcessInfo.processInfo.systemUptime
        // A data task reduces headers to a dictionary. A stream task keeps the
        // original field sequence and leaves Cookie and redirect policy to core.
        let stream = session.streamTask(withHostName: request.host, port: request.port)
        defer { stream.cancel() }
        stream.resume()
        if request.secure { stream.startSecureConnection() }

        func remaining() throws -> TimeInterval {
            let time = request.timeout - (ProcessInfo.processInfo.systemUptime - start)
            guard time > 0 else { throw HostFailure("timeout", "HTTP request timed out") }
            return time
        }

        do {
            let timeout = try remaining()
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                stream.write(request.bytes, timeout: timeout) { error in
                    if let error { continuation.resume(throwing: error) }
                    else { continuation.resume() }
                }
            }
            var response = WireResponse(head: request.head)
            var firstByte: Double?
            while !response.complete {
                let timeout = try remaining()
                let (data, eof) = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<(Data, Bool), Error>) in
                    stream.readData(ofMinLength: 1, maxLength: 65_536, timeout: timeout) { data, eof, error in
                        if let error { continuation.resume(throwing: error) }
                        else { continuation.resume(returning: (data ?? Data(), eof)) }
                    }
                }
                if !data.isEmpty && firstByte == nil {
                    firstByte = (ProcessInfo.processInfo.systemUptime - start) * 1000
                }
                try response.feed(data, eof: eof)
            }
            var timing = ["totalMs": (ProcessInfo.processInfo.systemUptime - start) * 1000]
            timing["ttfbMs"] = firstByte
            return ["status": response.status, "headers": response.headers,
                    "body": response.body.base64EncodedString(), "url": request.url, "timing": timing]
        } catch let error as URLError {
            switch error.code {
            case .timedOut: throw HostFailure("timeout", error.localizedDescription)
            case .cancelled: throw HostFailure("cancelled", error.localizedDescription)
            case .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted,
                 .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid,
                 .clientCertificateRejected, .clientCertificateRequired:
                throw HostFailure("tls", error.localizedDescription)
            default: throw HostFailure("network", error.localizedDescription)
            }
        }
    }
}

struct WireRequest {
    let url: String
    let host: String
    let port: Int
    let secure: Bool
    let timeout: TimeInterval
    let head: Bool
    let bytes: Data

    init(_ values: [String: Any]) throws {
        guard let url = values["url"] as? String, let parts = URLComponents(string: url),
              let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = parts.host?.lowercased(), Allowlist.contains(host),
              parts.user == nil, parts.password == nil else {
            throw HostFailure.invalid("HTTP URL")
        }
        let port = parts.port ?? (scheme == "https" ? 443 : 80)
        guard (1...65535).contains(port) else { throw HostFailure.invalid("HTTP port") }
        guard scheme == "https" || host == "127.0.0.1" else {
            throw HostFailure("denied", "HTTPS is required")
        }
        guard let method = values["method"] as? String, ["GET", "POST", "HEAD"].contains(method),
              let timeoutValue = values["timeoutMs"] as? NSNumber,
              timeoutValue.doubleValue.isFinite, timeoutValue.doubleValue > 0,
              let headers = values["headers"] as? [[String]] else {
            throw HostFailure.invalid("HTTP request")
        }

        let body: Data
        if let value = values["body"], !(value is NSNull) {
            guard let encoded = value as? String, let decoded = Data(base64Encoded: encoded) else {
                throw HostFailure.invalid("HTTP body")
            }
            body = decoded
        } else { body = Data() }

        let path = parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath
        let target = path + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
        let authority = host + (parts.port.map { ":\($0)" } ?? "")
        var lines = ["\(method) \(target) HTTP/1.1", "Host: \(authority)", "Connection: close"]
        var hasEncoding = false
        for pair in headers {
            guard pair.count == 2, Self.isToken(pair[0]), Self.isFieldValue(pair[1]) else {
                throw HostFailure.invalid("HTTP header")
            }
            let name = pair[0].lowercased()
            // These control the actual destination and framing, which the host owns.
            guard !["host", "connection", "content-length", "transfer-encoding", "upgrade", "expect"].contains(name)
            else { throw HostFailure.invalid("HTTP header \(name)") }
            hasEncoding = hasEncoding || name == "accept-encoding"
            lines.append("\(pair[0]): \(pair[1])")
        }
        if !hasEncoding { lines.append("Accept-Encoding: identity") }
        if !body.isEmpty || method == "POST" { lines.append("Content-Length: \(body.count)") }

        self.url = url
        self.host = host
        self.port = port
        self.secure = scheme == "https"
        self.timeout = timeoutValue.doubleValue / 1000
        self.head = method == "HEAD"
        self.bytes = Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8) + body
    }

    static func isToken(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
                || "!#$%&'*+-.^`_|~".utf8.contains($0)
        }
    }

    static func isFieldValue(_ value: String) -> Bool {
        value.utf8.allSatisfy { $0 == 9 || ($0 >= 32 && $0 != 127) }
    }
}

struct WireResponse {
    private enum State {
        case headers, fixed(Int), untilEOF, chunkSize, chunk(Int), chunkEnd, trailers, done
    }

    private static let lineEnd = Data([13, 10])
    private static let headerEnd = Data([13, 10, 13, 10])
    private static let malformed = HostFailure("network", "Malformed HTTP response")
    private let head: Bool
    private var state = State.headers
    private var buffer = Data()
    private(set) var status = 0
    private(set) var headers: [[String]] = []
    private(set) var body = Data()

    init(head: Bool) { self.head = head }

    var complete: Bool {
        if case .done = state { return true }
        return false
    }

    mutating func feed(_ data: Data, eof: Bool = false) throws {
        buffer.append(data)
        while try consume(eof: eof) {}
        if eof && !complete { throw Self.malformed }
    }

    private mutating func consume(eof: Bool) throws -> Bool {
        switch state {
        case .headers:
            guard let bytes = try takeLine(through: Self.headerEnd) else { return false }
            try readHeaders(bytes)
        case .fixed(let length):
            let count = min(length, buffer.count)
            body.append(take(count))
            state = count == length ? .done : .fixed(length - count)
            return false
        case .untilEOF:
            body.append(take(buffer.count))
            if eof { state = .done }
            return false
        case .chunkSize:
            guard let bytes = try takeLine(through: Self.lineEnd) else { return false }
            let size = Self.latin1(bytes).prefix(while: { $0 != ";" })
            guard !size.isEmpty, size.utf8.allSatisfy({
                (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0)
            }), let length = Int(size, radix: 16) else { throw Self.malformed }
            state = length == 0 ? .trailers : .chunk(length)
        case .chunk(let length):
            let count = min(length, buffer.count)
            body.append(take(count))
            state = count == length ? .chunkEnd : .chunk(length - count)
            return count == length
        case .chunkEnd:
            guard buffer.count >= 2 else { return false }
            guard take(2) == Self.lineEnd else { throw Self.malformed }
            state = .chunkSize
        case .trailers:
            guard let bytes = try takeLine(through: Self.lineEnd) else { return false }
            if bytes.isEmpty { state = .done }
            else { headers.append(try Self.field(Self.latin1(bytes))) }
        case .done:
            return false
        }
        return true
    }

    private mutating func readHeaders(_ bytes: Data) throws {
        let lines = Self.latin1(bytes).components(separatedBy: "\r\n")
        let start = lines[0].split(separator: " ", maxSplits: 2)
        guard start.count >= 2, ["HTTP/1.0", "HTTP/1.1"].contains(start[0]),
              start[1].count == 3, let code = Int(start[1]), (100...599).contains(code), code != 101
        else { throw Self.malformed }
        let fields = try lines.dropFirst().map(Self.field)
        if code < 200 { return }
        status = code
        headers = fields
        if head || code == 204 || code == 304 {
            state = .done
            return
        }

        let encodings = fields.filter { $0[0] == "transfer-encoding" }.map { $0[1].lowercased() }
        let lengths = fields.filter { $0[0] == "content-length" }.flatMap { $0[1].split(separator: ",", omittingEmptySubsequences: false) }
        if !encodings.isEmpty {
            guard encodings == ["chunked"], lengths.isEmpty else { throw Self.malformed }
            state = .chunkSize
        } else if let first = lengths.first {
            let decimal = first.trimmingCharacters(in: .whitespaces)
            guard !decimal.isEmpty, decimal.utf8.allSatisfy({ (48...57).contains($0) }),
                  lengths.allSatisfy({ $0.trimmingCharacters(in: .whitespaces) == decimal }),
                  let size = Int(decimal) else { throw Self.malformed }
            state = size == 0 ? .done : .fixed(size)
        } else {
            state = .untilEOF
        }
    }

    private static func field(_ line: String) throws -> [String] {
        guard let colon = line.firstIndex(of: ":"), WireRequest.isToken(String(line[..<colon])) else {
            throw malformed
        }
        let value = line[line.index(after: colon)...].trimmingCharacters(in: CharacterSet(charactersIn: " \t"))
        guard WireRequest.isFieldValue(value) else { throw malformed }
        return [line[..<colon].lowercased(), value]
    }

    private static func latin1(_ data: Data) -> String {
        // Foundation's .isoLatin1 decoder can reject control bytes on Darwin.
        String(String.UnicodeScalarView(data.map { UnicodeScalar($0) }))
    }

    private mutating func takeLine(through delimiter: Data) throws -> Data? {
        guard let end = buffer.range(of: delimiter) else {
            if buffer.count > 65_536 { throw Self.malformed }
            return nil
        }
        guard end.lowerBound - buffer.startIndex <= 65_536 else { throw Self.malformed }
        let line = Data(buffer[..<end.lowerBound])
        buffer.removeFirst(end.upperBound - buffer.startIndex)
        return line
    }

    private mutating func take(_ count: Int) -> Data {
        let data = Data(buffer.prefix(count))
        buffer.removeFirst(count)
        return data
    }
}
