import Foundation
import Network
import XCTest

final class HTTPTests: XCTestCase {
    // REV2-9: gzip is smaller on the wire than the decoded byte limit.
    func testDecodedResponseLimit() async throws {
        let server = try await LocalHTTP.start()
        defer { server.stop() }
        let http = HTTP(loopbackPort: Int(server.port))
        var request: [String: Any] = [
            "method": "GET", "url": "http://127.0.0.1:\(server.port)/gzip",
            "headers": [[String]](), "timeoutMs": 3000, "maxBytes": 65
        ]
        let reply = try await http.request(request)
        XCTAssertEqual(reply["body"] as? String, Data(repeating: 65, count: 65).base64EncodedString())
        request["maxBytes"] = 64
        do {
            _ = try await http.request(request)
            XCTFail("The decoded limit must reject a gzip body over 64 bytes")
        } catch let error as HostFailure { XCTAssertEqual(error.code, "io") }
    }

    func testGzipDecodesAcrossEveryInputSplit() throws {
        let gzip = try XCTUnwrap(Data(base64Encoded: "H4sIAAAAAAAAE3N0pBAAAG6u9/xBAAAA"))
        let wire = Data("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: \(gzip.count)\r\n\r\n".utf8) + gzip
        for split in 0...wire.count {
            var response = WireResponse(head: false, maxBytes: 65)
            try response.feed(Data(wire.prefix(split)))
            try response.feed(Data(wire.dropFirst(split)), eof: true)
            XCTAssertEqual(response.body, Data(repeating: 65, count: 65))
        }
        var oversized = WireResponse(head: false)
        XCTAssertThrowsError(try oversized.feed(Data(
            "HTTP/1.1 200 OK\r\nContent-Length: 25165825\r\n\r\n".utf8
        ))) { XCTAssertEqual(($0 as? HostFailure)?.code, "io") }
    }

    func testSessionPreservesRepeatedHeadersAndDoesNotFollowOrStoreCookies() async throws {
        let server = try await LocalHTTP.start()
        defer { server.stop() }
        let http = HTTP(loopbackPort: Int(server.port))
        let prefix = "http://127.0.0.1:\(server.port)"
        let first = try await http.request([
            "method": "GET", "url": prefix + "/redirect", "headers": [[String]](), "timeoutMs": 3000
        ])
        XCTAssertEqual(first["status"] as? Int, 302)
        XCTAssertEqual(first["url"] as? String, prefix + "/redirect")
        XCTAssertEqual(first["headers"] as? [[String]], [
            ["location", "/echo"], ["set-cookie", "first=1; Path=/"],
            ["x-order", "between"], ["set-cookie", "second=2; Expires=Wed, 21 Oct 2030 07:28:00 GMT"],
            ["content-length", "0"]
        ])

        let next = try await http.request([
            "method": "GET", "url": prefix + "/echo", "headers": [[String]](), "timeoutMs": 3000
        ])
        XCTAssertEqual(next["body"] as? String, Data("clean".utf8).base64EncodedString())
        let manual = try await http.request([
            "method": "POST", "url": prefix + "/echo", "headers": [["Cookie", "explicit=1"]], "timeoutMs": 3000,
            "body": Data("fixture".utf8).base64EncodedString()
        ])
        XCTAssertEqual(manual["body"] as? String, Data("explicit=1".utf8).base64EncodedString())
        XCTAssertEqual(server.hitCount, 3)
    }

    func testWireParserAcrossEverySplit() throws {
        let wire = Data(("HTTP/1.1 103 Early Hints\r\nLink: </foo>\r\n\r\n"
            + "HTTP/1.1 200 OK\r\nX-Multi: one\r\nTransfer-Encoding: chunked\r\nX-Multi: two\r\n\r\n"
            + "2;foo=bar\r\nAB\r\n3\r\nCDE\r\n0\r\nX-Trailer: tail\r\n\r\n").utf8)
        for split in 0...wire.count {
            var response = WireResponse(head: false)
            try response.feed(Data(wire.prefix(split)))
            try response.feed(Data(wire.dropFirst(split)), eof: true)
            XCTAssertEqual(response.status, 200)
            XCTAssertEqual(response.body, Data("ABCDE".utf8))
            XCTAssertEqual(response.headers.map { $0[0] }, ["x-multi", "transfer-encoding", "x-multi", "x-trailer"])
        }
        for end in 0..<wire.count {
            var response = WireResponse(head: false)
            XCTAssertThrowsError(try response.feed(Data(wire.prefix(end)), eof: true))
        }
    }

    func testAllowlistAndFraming() throws {
        for denied in ["https://example.invalid", "https://jlu.edu.cn.example.invalid",
                       "https://api.github.com@example.invalid", "ftp://api.github.com"] {
            XCTAssertThrowsError(try WireRequest(["method": "GET", "url": denied, "headers": [[String]](), "timeoutMs": 1]))
        }
        for allowed in ["https://cas.jlu.edu.cn", "https://api.github.com", "https://jdyy.cn", "http://test.jdyy.cn",
                        "https://jlu.edu.cn", "https://release-assets.githubusercontent.com"] {
            XCTAssertNoThrow(try WireRequest(["method": "HEAD", "url": allowed, "headers": [[String]](), "timeoutMs": 1]))
        }
        XCTAssertThrowsError(try WireRequest(["method": "GET", "url": "https://api.github.com",
                                             "headers": [["X-ID", "x\r\nInjected: b"]], "timeoutMs": 1]))
    }

    func testLoopbackRequiresExplicitDebugPort() {
        let request: [String: Any] = [
            "method": "GET", "url": "http://127.0.0.1:18091/echo", "headers": [[String]](), "timeoutMs": 1000
        ]
        XCTAssertThrowsError(try WireRequest(request))
        XCTAssertThrowsError(try WireRequest(request, loopbackPort: 18092))
        #if DEBUG
        XCTAssertNoThrow(try WireRequest(request, loopbackPort: 18091))
        #else
        XCTAssertThrowsError(try WireRequest(request, loopbackPort: 18091))
        #endif
    }
}

final class LocalHTTP: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "superjlu.tests.http")
    private var hits = 0

    private init() throws {
        let options = NWParameters.tcp
        options.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: options)
    }

    static func start() async throws -> LocalHTTP {
        let local = try LocalHTTP()
        local.listener.newConnectionHandler = { [weak local] in local?.accept($0) }
        try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void, Error>) in
            local.listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    local.listener.stateUpdateHandler = nil
                    reply.resume()
                case .failed(let error):
                    local.listener.stateUpdateHandler = nil
                    reply.resume(throwing: error)
                default: break
                }
            }
            local.listener.start(queue: local.queue)
        }
        return local
    }

    var port: UInt16 { listener.port!.rawValue }
    var hitCount: Int { queue.sync { hits } }
    func stop() { listener.cancel() }

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        receive(connection, accumulated: Data())
    }

    private func receive(_ connection: NWConnection, accumulated: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [self] data, _, end, error in
            let bytes = accumulated + (data ?? Data())
            let text = String(decoding: bytes, as: UTF8.self)
            if bytes.first == 22 { // TLS client hello sent to this plain fixture.
                connection.send(content: Data("HTTP/1.1 400 Bad Request\r\n\r\n".utf8),
                                completion: .contentProcessed { _ in connection.cancel() })
                return
            }
            guard text.contains("\r\n\r\n") else {
                if end || error != nil { connection.cancel() }
                else { self.receive(connection, accumulated: bytes) }
                return
            }
            self.hits += 1
            if text.hasPrefix("GET /silent ") {
                connection.receive(minimumIncompleteLength: 1, maximumLength: 1) { _, _, _, _ in connection.cancel() }
                return
            }
            let raw: String
            if text.hasPrefix("GET /gzip ") {
                let body = Data(base64Encoded: "H4sIAAAAAAAAE3N0pBAAAG6u9/xBAAAA")!
                let header = "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: \(body.count)\r\n\r\n"
                connection.send(content: Data(header.utf8) + body, completion: .contentProcessed { _ in connection.cancel() })
                return
            } else if text.hasPrefix("GET /redirect ") {
                raw = "HTTP/1.1 302 Found\r\nLocation: /echo\r\nSet-Cookie: first=1; Path=/\r\nX-Order: between\r\n"
                    + "Set-Cookie: second=2; Expires=Wed, 21 Oct 2030 07:28:00 GMT\r\nContent-Length: 0\r\n\r\n"
            } else {
                let cookie = text.components(separatedBy: "\r\n").first { $0.lowercased().hasPrefix("cookie: ") }
                let body = cookie.map { String($0.dropFirst(8)) } ?? "clean"
                raw = "HTTP/1.1 200 OK\r\nContent-Length: \(body.utf8.count)\r\n\r\n\(body)"
            }
            connection.send(content: Data(raw.utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
    }
}

extension HTTPTests {
    func testEncodedHostCharactersAreRejectedBeforeNetworking() {
        for escape in ["%00", "%2f", "%23", "%2e", "%25"] {
            let request: [String: Any] = ["url": "https://cas\(escape).jlu.edu.cn", "method": "GET",
                                           "headers": [[String]](), "timeoutMs": 1]
            XCTAssertThrowsError(try WireRequest(request)) { XCTAssertEqual(($0 as? HostFailure)?.code, "denied") }
        }
    }

    func testResponseMetadataLimitIncludesInterimHeadersAndTrailers() throws {
        for prefix in ["HTTP/1.1 200 OK\r\nX: ", "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\nX: ",
                       String(repeating: "HTTP/1.1 103 Hints\r\n\r\n", count: 1200) + "HTTP/1.1 200 OK\r\nX: "] {
            var response = WireResponse(head: false)
            try response.feed(Data(prefix.utf8))
            XCTAssertThrowsError(try (0..<80).forEach { _ in
                try response.feed(Data(repeating: 65, count: 1024))
            }) { XCTAssertEqual(($0 as? HostFailure)?.message, "HTTP response metadata exceeds 64 KiB") }
        }
    }

    func testTransportClassifiesTimeoutRefusalAndTLS() async throws {
        let server = try await LocalHTTP.start()
        defer { server.stop() }
        func expect(_ code: String, url: String, port: UInt16, timeout: Int) async {
            let start = ContinuousClock.now
            do {
                _ = try await HTTP(loopbackPort: Int(port)).request([
                    "method": "GET", "url": url, "headers": [[String]](), "timeoutMs": timeout
                ])
                XCTFail("Expected \(code)")
            } catch let error as HostFailure {
                XCTAssertEqual(error.code, code, error.message)
                // TLS 失败要立即报错而不是等满 5 秒超时；CI 机器偶尔慢到 2.7 秒，上限放到 4 秒仍能区分
                if code == "tls" { XCTAssertLessThan(start.duration(to: .now), .seconds(4)) }
            } catch { XCTFail("\(error)") }
        }
        await expect("timeout", url: "http://127.0.0.1:\(server.port)/silent", port: server.port, timeout: 150)
        await expect("tls", url: "https://127.0.0.1:\(server.port)/", port: server.port, timeout: 5000)
        let unused = try await LocalHTTP.start()
        let port = unused.port
        unused.stop()
        await expect("network", url: "http://127.0.0.1:\(port)/", port: port, timeout: 3000)
    }
}

#if os(macOS)
extension HTTPTests {
    func testTLSCertificateVerificationFailsImmediately() async throws {
        let environment = ProcessInfo.processInfo.environment
        let configured = environment["SUPERJLU_TEST_TLS_PORT"] ?? environment["TEST_RUNNER_SUPERJLU_TEST_TLS_PORT"]
        guard let port = configured.flatMap(Int.init) else { throw XCTSkip("Start the self-signed loopback TLS fixture") }
        let start = ContinuousClock.now
        do {
            _ = try await HTTP(loopbackPort: port).request([
                "method": "GET", "url": "https://127.0.0.1:\(port)/", "headers": [[String]](), "timeoutMs": 5000
            ])
            XCTFail("The self-signed fixture must fail trust evaluation")
        } catch let error as HostFailure {
            XCTAssertEqual(error.code, "tls")
            XCTAssertTrue(error.message.contains("certificate"), error.message)
            XCTAssertLessThan(start.duration(to: .now), .seconds(2))
            print("Loopback certificate rejected in \(start.duration(to: .now))")
        }
    }
}
#endif
