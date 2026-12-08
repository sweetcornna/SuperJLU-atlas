import Foundation
import Network
import Security
import zlib

final class HTTP {
    private let loopbackPort: Int?
    private static let queue = DispatchQueue(label: appID + ".http", attributes: .concurrent)

    init(loopbackPort: Int? = nil) {
        #if DEBUG
        self.loopbackPort = loopbackPort ?? DebugSchoolSimulator.origin?.port
        #else
        self.loopbackPort = nil
        #endif
    }

    func request(_ values: [String: Any]) async throws -> [String: Any] {
        let request = try WireRequest(values, loopbackPort: loopbackPort)
        let start = ProcessInfo.processInfo.systemUptime
        let parameters: NWParameters
        if request.secure {
            let tls = NWProtocolTLS.Options()
            sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
            sec_protocol_options_set_tls_server_name(tls.securityProtocolOptions, request.host)
            parameters = NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
        } else {
            parameters = .tcp
        }
        let connection = NWConnection(host: NWEndpoint.Host(request.host), port: NWEndpoint.Port(rawValue: UInt16(request.port))!,
                                      using: parameters)
        defer { connection.cancel() }
        do {
            let response = try await withThrowingTaskGroup(of: (WireResponse, Double?).self) { group in
                group.addTask {
                    try await withTaskCancellationHandler {
                        try await Self.connect(connection)
                        try await Self.send(request.bytes, over: connection)
                        var response = WireResponse(head: request.head, maxBytes: request.maxBytes)
                        var firstByte: Double?
                        while !response.complete {
                            let (data, eof) = try await Self.receive(connection)
                            if !data.isEmpty && firstByte == nil {
                                firstByte = (ProcessInfo.processInfo.systemUptime - start) * 1000
                            }
                            try response.feed(data, eof: eof)
                        }
                        return (response, firstByte)
                    } onCancel: { connection.cancel() }
                }
                group.addTask {
                    try await Task.sleep(for: .seconds(request.timeout))
                    throw HostFailure("timeout", "HTTP request timed out")
                }
                defer { group.cancelAll() }
                return try await group.next()!
            }
            var timing = ["totalMs": (ProcessInfo.processInfo.systemUptime - start) * 1000]
            timing["ttfbMs"] = response.1
            return ["status": response.0.status, "headers": response.0.headers,
                    "body": response.0.body.base64EncodedString(), "url": request.url, "timing": timing]
        } catch let error as NWError {
            throw Self.failure(error)
        } catch is CancellationError {
            throw HostFailure("cancelled", "HTTP request cancelled")
        }
    }

    private static func connect(_ connection: NWConnection) async throws {
        try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void, Error>) in
            connection.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    connection.stateUpdateHandler = nil
                    reply.resume()
                case .waiting(let error), .failed(let error):
                    connection.stateUpdateHandler = nil
                    reply.resume(throwing: error)
                case .cancelled:
                    connection.stateUpdateHandler = nil
                    reply.resume(throwing: CancellationError())
                default: break
                }
            }
            connection.start(queue: queue)
        }
    }

    private static func send(_ data: Data, over connection: NWConnection) async throws {
        try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void, Error>) in
            connection.send(content: data, completion: .contentProcessed { error in
                if let error { reply.resume(throwing: error) }
                else { reply.resume() }
            })
        }
    }

    private static func receive(_ connection: NWConnection) async throws -> (Data, Bool) {
        try await withCheckedThrowingContinuation { reply in
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, eof, error in
                if let error { reply.resume(throwing: error) }
                else { reply.resume(returning: (data ?? Data(), eof)) }
            }
        }
    }

    static func failure(_ error: NWError) -> HostFailure {
        switch error {
        case .dns(let code): return HostFailure("network", "DNS resolution failed (\(code))")
        case .posix(.ETIMEDOUT): return HostFailure("timeout", "HTTP request timed out")
        case .posix(.ECANCELED): return HostFailure("cancelled", "HTTP request cancelled")
        case .tls(let status):
            let detail = SecCopyErrorMessageString(status, nil) as String? ?? String(status)
            switch status {
            case errSSLXCertChainInvalid, errSSLBadCert, errSSLUnknownRootCert, errSSLNoRootCert,
                 errSSLCertExpired, errSSLCertNotYetValid, errSSLHostNameMismatch,
                 errSSLPeerBadCert, errSSLPeerUnsupportedCert, errSSLPeerCertRevoked, errSSLPeerCertExpired,
                 errSSLPeerCertUnknown, errSSLPeerUnknownCA, errSecNotTrusted, errSecHostNameMismatch:
                return HostFailure("tls", "TLS certificate validation failed: \(detail)")
            default:
                return HostFailure("tls", "TLS handshake failed: \(detail)")
            }
        default: return HostFailure("network", error.localizedDescription)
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
    let maxBytes: Int
    let bytes: Data

    init(_ values: [String: Any], loopbackPort: Int? = nil) throws {
        guard let url = values["url"] as? String, let parts = URLComponents(string: url),
              let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = parts.percentEncodedHost?.lowercased(), !host.isEmpty,
              host.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 46 }),
              parts.user == nil, parts.password == nil else {
            throw HostFailure.invalid("HTTP URL")
        }
        let port = parts.port ?? (scheme == "https" ? 443 : 80)
        guard (1...65535).contains(port) else { throw HostFailure.invalid("HTTP port") }
        #if DEBUG
        let permitted = loopbackPort.map { host == "127.0.0.1" && $0 == port }
            ?? Allowlist.contains(host)
        #else
        let permitted = Allowlist.contains(host)
        #endif
        guard permitted else { throw HostFailure.invalid("HTTP URL") }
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
        if !hasEncoding { lines.append("Accept-Encoding: gzip, deflate") }
        if !body.isEmpty || method == "POST" { lines.append("Content-Length: \(body.count)") }

        self.url = url
        self.host = host
        self.port = port
        self.secure = scheme == "https"
        self.timeout = timeoutValue.doubleValue / 1000
        self.head = method == "HEAD"
        if let limit = values["maxBytes"] {
            guard let count = limit as? Int, count >= 0 else { throw HostFailure.invalid("HTTP maxBytes") }
            maxBytes = count
        } else {
            maxBytes = WireResponse.defaultMaxBytes
        }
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
    static let defaultMaxBytes = 24 * 1024 * 1024
    private static let metadataLimit = 64 * 1024
    private static let metadataTooLarge = HostFailure("network", "HTTP response metadata exceeds 64 KiB")
    private static let oversized = HostFailure("io", "Decoded HTTP response exceeds maxBytes")
    private let head: Bool
    private let maxBytes: Int
    private var decoder: HTTPInflater?
    private var state = State.headers
    private var buffer = Data()
    private var scanOffset = 0
    private var metadataBytes = 0
    private(set) var status = 0
    private(set) var headers: [[String]] = []
    private(set) var body = Data()

    init(head: Bool, maxBytes: Int = defaultMaxBytes) {
        self.head = head
        self.maxBytes = maxBytes
    }

    var complete: Bool {
        if case .done = state { return true }
        return false
    }

    mutating func feed(_ data: Data, eof: Bool = false) throws {
        buffer.append(data)
        while try consume(eof: eof) {}
        if eof && !complete {
            if status == 0, buffer.isEmpty, metadataBytes == 0 {
                throw HostFailure("network", "Connection closed before HTTP response")
            }
            throw Self.malformed
        }
        if complete, let decoder, !decoder.finished { throw HTTPInflater.invalid }
    }

    private mutating func consume(eof: Bool) throws -> Bool {
        switch state {
        case .headers:
            guard let bytes = try takeLine(through: Self.headerEnd) else { return false }
            try readHeaders(bytes)
        case .fixed(let length):
            let count = min(length, buffer.count)
            try appendBody(take(count))
            state = count == length ? .done : .fixed(length - count)
            return false
        case .untilEOF:
            try appendBody(take(buffer.count))
            if eof { state = .done }
            return false
        case .chunkSize:
            guard let bytes = try takeLine(through: Self.lineEnd, countAsHeader: false) else { return false }
            let size = Self.latin1(bytes).prefix(while: { $0 != ";" })
            guard !size.isEmpty, size.utf8.allSatisfy({
                (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0)
            }), let length = Int(size, radix: 16) else { throw Self.malformed }
            state = length == 0 ? .trailers : .chunk(length)
        case .chunk(let length):
            let count = min(length, buffer.count)
            try appendBody(take(count))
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

    private mutating func appendBody(_ data: Data) throws {
        if let decoder {
            let limit = maxBytes
            try decoder.decode(data) { output in
                guard output.count <= limit - body.count else { throw Self.oversized }
                body.append(contentsOf: output)
            }
        } else {
            guard data.count <= maxBytes - body.count else { throw Self.oversized }
            body.append(data)
        }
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

        let coding = fields.filter { $0[0] == "content-encoding" }.map { $0[1].lowercased() }
        switch coding {
        case [], ["identity"]: break
        case ["gzip"], ["x-gzip"], ["deflate"]:
            decoder = try HTTPInflater(gzip: coding[0] != "deflate")
            headers.removeAll { $0[0] == "content-encoding" || $0[0] == "content-length" }
        default:
            throw HTTPInflater.invalid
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
            if decoder == nil, size > maxBytes { throw Self.oversized }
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

    private mutating func takeLine(through delimiter: Data, countAsHeader: Bool = true) throws -> Data? {
        let limit = Self.metadataLimit - (countAsHeader ? metadataBytes : 0)
        let start = buffer.startIndex + scanOffset
        let stop = buffer.startIndex + min(buffer.count, limit)
        if start <= stop, let end = buffer.range(of: delimiter, in: start..<stop) {
            let line = Data(buffer[..<end.lowerBound])
            let length = end.upperBound - buffer.startIndex
            if countAsHeader { metadataBytes += length }
            buffer.removeFirst(length)
            scanOffset = 0
            return line
        }
        guard buffer.count < limit else { throw Self.metadataTooLarge }
        scanOffset = max(0, buffer.count - delimiter.count + 1)
        return nil
    }

    private mutating func take(_ count: Int) -> Data {
        let data = Data(buffer.prefix(count))
        buffer.removeFirst(count)
        return data
    }
}

private final class HTTPInflater {
    static let invalid = HostFailure("io", "Invalid or unsupported HTTP content encoding")
    private var stream = z_stream()
    private let gzip: Bool
    private(set) var finished = false

    init(gzip: Bool) throws {
        self.gzip = gzip
        guard inflateInit2_(&stream, gzip ? 31 : 15, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw Self.invalid
        }
    }

    deinit { inflateEnd(&stream) }

    func decode(_ input: Data, append: (UnsafeBufferPointer<UInt8>) throws -> Void) throws {
        guard !input.isEmpty else { return }
        try input.withUnsafeBytes { bytes in
            stream.next_in = UnsafeMutablePointer(mutating: bytes.bindMemory(to: UInt8.self).baseAddress!)
            stream.avail_in = UInt32(bytes.count)
            try withUnsafeTemporaryAllocation(of: UInt8.self, capacity: 16_384) { buffer in
                repeat {
                    if finished {
                        guard gzip, inflateReset(&stream) == Z_OK else { throw Self.invalid }
                        finished = false
                    }
                    stream.next_out = buffer.baseAddress!
                    stream.avail_out = UInt32(buffer.count)
                    let result = inflate(&stream, Z_NO_FLUSH)
                    let used = buffer.count - Int(stream.avail_out)
                    try append(UnsafeBufferPointer(start: buffer.baseAddress, count: used))
                    switch result {
                    case Z_STREAM_END: finished = true
                    case Z_OK: break
                    case Z_BUF_ERROR where stream.avail_in == 0: return
                    default: throw Self.invalid
                    }
                } while stream.avail_in > 0 || (!finished && stream.avail_out == 0)
            }
        }
    }
}
