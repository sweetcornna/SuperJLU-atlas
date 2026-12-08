#if os(macOS)
import AppKit

@MainActor
final class DesktopClipboard {
    let board: NSPasteboard
    private var sensitiveChange: Int?
    private var expiry: Timer?

    init(_ board: NSPasteboard) { self.board = board }

    func write(_ text: String, sensitive: Bool, seconds: Double) throws {
        clear()
        let item = NSPasteboardItem()
        item.setString(text, forType: .string)
        if sensitive {
            item.setData(Data(), forType: .init("org.nspasteboard.ConcealedType"))
            item.setData(Data(), forType: .init("org.nspasteboard.TransientType"))
        }
        guard board.writeObjects([item]) else { throw HostFailure("io", "Could not write clipboard") }
        if sensitive {
            sensitiveChange = board.changeCount
            expiry = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
                MainActor.assumeIsolated { self?.clearSensitive() }
            }
        }
    }

    func clear() {
        stopTracking()
        board.clearContents()
    }

    func clearSensitive() {
        if sensitiveChange == board.changeCount { board.clearContents() }
        stopTracking()
    }

    private func stopTracking() {
        expiry?.invalidate()
        expiry = nil
        sensitiveChange = nil
    }
}
#endif
