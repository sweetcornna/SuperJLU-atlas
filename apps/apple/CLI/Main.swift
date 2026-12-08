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
            guard let lock = try AppDataLock.acquire(appDataDirectory()) else {
                throw RuntimeFailure(message: "请先退出 SuperJLU 或其他正在运行的 superjlu 命令")
            }
            defer { lock.release() }
            let runtime = try CoreRuntime(script: resource, host: .standard(platform: "headless", bundle: bundle))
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
