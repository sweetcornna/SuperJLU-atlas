import Darwin
import Foundation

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

    static func readToEnd() async throws -> Data {
        try await withCheckedThrowingContinuation { reply in
            input.async {
                reply.resume(with: Result { try FileHandle.standardInput.readToEnd() ?? Data() })
            }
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
