import Darwin
import Foundation
import JavaScriptCore

@main
struct CLI {
    @MainActor
    static func main() async {
        let executable = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let contents = executable.deletingLastPathComponent().deletingLastPathComponent()
        let bundle = Bundle(url: contents.deletingLastPathComponent()) ?? .main
        let resource = contents.appendingPathComponent("Resources/core.iife.js")
        let code: Int32
        do {
            let runtime = try CoreRuntime(script: resource, bundle: bundle)
            _ = try await runtime.run("await core.init()")
            let argv = Array(CommandLine.arguments.dropFirst())
            if argv == ["mcp"] {
                try await serve(runtime)
                code = 0
            } else {
                let result = try await runtime.run("return await core.cli.run(argv, io)", arguments: ["argv": argv])
                code = result.toInt32()
            }
        } catch {
            Stdio.write("superjlu: \(error.localizedDescription)\n", to: .standardError)
            code = 1
        }
        exit(code)
    }

    @MainActor
    private static func serve(_ runtime: CoreRuntime) async throws {
        try await withThrowingTaskGroup(of: Void.self) { requests in
            while let line = await Stdio.line() {
                if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
                requests.addTask { @MainActor in try await handle(line, runtime: runtime) }
            }
            try await requests.waitForAll()
        }
    }

    @MainActor
    private static func handle(_ line: String, runtime: CoreRuntime) async throws {
        let message: Any
        do { message = try decodedJSON(Data(line.utf8)) }
        catch {
            try send(["jsonrpc": "2.0", "id": null, "error": ["code": -32700, "message": "Parse error"]])
            return
        }
        do {
            let response = try await runtime.run("return await core.mcp.handle(request)", arguments: ["request": message])
            if !response.isUndefined && !response.isNull, let value = response.toObject() {
                try send(value)
            }
        } catch {
            if let id = (message as? [String: Any])?["id"] {
                try send(["jsonrpc": "2.0", "id": id, "error": ["code": -32603, "message": "Internal error"]])
            }
            Stdio.write("superjlu mcp: \(error.localizedDescription)\n", to: .standardError)
        }
    }

    private static func send(_ message: Any) throws {
        let data = try encodedJSON(message) + Data([10])
        try FileHandle.standardOutput.write(contentsOf: data)
    }
}

enum Stdio {
    private static let input = DispatchQueue(label: appID + ".stdin")

    static func write(_ value: String, to handle: FileHandle) {
        try? handle.write(contentsOf: Data(value.utf8))
    }

    static func line() async -> String? {
        await withCheckedContinuation { reply in
            input.async { reply.resume(returning: readLine()) }
        }
    }

    static func prompt(_ question: String, secret: Bool) async -> String? {
        await withCheckedContinuation { reply in
            input.async {
                if secret {
                    var buffer = [CChar](repeating: 0, count: 4096)
                    let result = readpassphrase(question, &buffer, buffer.count, RPP_REQUIRE_TTY)
                    reply.resume(returning: result.map { String(cString: $0) })
                } else {
                    write(question, to: .standardError)
                    reply.resume(returning: readLine())
                }
            }
        }
    }
}
