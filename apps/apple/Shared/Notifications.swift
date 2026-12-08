import Foundation
import UserNotifications

struct Notice {
    let id: String
    let content: UNMutableNotificationContent

    init(_ values: [String: Any]) throws {
        guard let id = values["id"] as? String, !id.isEmpty,
              let title = values["title"] as? String, let body = values["body"] as? String else {
            throw HostFailure.invalid("notification")
        }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        if let thread = values["threadId"] as? String { content.threadIdentifier = thread }
        if let link = values["deepLink"] as? String, URL(string: link)?.scheme == "superjlu" {
            content.userInfo["deepLink"] = link
        }
        self.id = id
        self.content = content
    }
}

@MainActor
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    nonisolated private static let prefix = "superjlu.schedule."
    private let test: Bool
    private var schedulePrefix: String { test ? "superjlu.test.schedule." : Self.prefix }
    var event: (([String: Any]) -> Void)?
    private var replacement: Task<Void, Error>?

    init(test: Bool = false) {
        self.test = test
        super.init()
    }

    func connect() {
        UNUserNotificationCenter.current().delegate = self
    }

    func permission(request: Bool) async throws -> String {
        let center = UNUserNotificationCenter.current()
        if request { _ = try await center.requestAuthorization(options: [.alert, .sound, .badge]) }
        switch await center.notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "granted"
        case .denied: return "denied"
        default: return "default"
        }
    }

    static func scheduleRequests(_ list: [[String: Any]], now: Date, prefix: String = prefix) throws -> [UNNotificationRequest] {
        var seen = Set<String>()
        return try list.compactMap { values -> (Date, Notice)? in
            guard let timestamp = values["at"] as? String, let date = SchoolTime.parse(timestamp) else {
                throw HostFailure.invalid("notification timestamp")
            }
            let notice = try Notice(values)
            return date > now ? (date, notice) : nil
        }.sorted { $0.0 < $1.0 }.filter { seen.insert($0.1.id).inserted }.prefix(64).map { date, notice in
            let units: Set<Calendar.Component> = [.calendar, .timeZone, .year, .month, .day, .hour, .minute, .second]
            let parts = SchoolTime.calendar.dateComponents(units, from: date)
            return UNNotificationRequest(identifier: prefix + notice.id, content: notice.content,
                                         trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false))
        }
    }

    func schedule(_ list: [[String: Any]]) async throws {
        let prefix = schedulePrefix
        let requests = try Self.scheduleRequests(list, now: .now, prefix: prefix)
        let previous = replacement
        let task = Task {
            _ = await previous?.result
            let center = UNUserNotificationCenter.current()
            let ids = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
            center.removePendingNotificationRequests(withIdentifiers: ids)
            for request in requests { try await self.add(request) }
        }
        replacement = task
        try await task.value
    }

    #if os(iOS)
    func badge(_ count: Int) async throws {
        do { try await UNUserNotificationCenter.current().setBadgeCount(count) }
        catch let error as UNError where error.code == .notificationsNotAllowed {
            throw HostFailure("denied", error.localizedDescription)
        }
    }
    #endif

    func show(_ notice: Notice) async throws {
        try await add(UNNotificationRequest(identifier: "superjlu.show." + notice.id, content: notice.content, trigger: nil))
    }

    private func add(_ request: UNNotificationRequest) async throws {
        do {
            try await UNUserNotificationCenter.current().add(request)
        } catch {
            if try await permission(request: false) != "granted" {
                throw HostFailure("denied", "Notification permission is required")
            }
            throw error
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.list, .banner, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        if let link = response.notification.request.content.userInfo["deepLink"] as? String {
            await MainActor.run { self.event?(["type": "deepLink", "url": link]) }
        }
    }
}
