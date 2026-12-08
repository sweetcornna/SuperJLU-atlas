import Foundation
import OSLog
import UserNotifications
#if os(iOS)
import BackgroundTasks
#endif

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
    #if os(iOS)
    static let refreshID = appID + ".reminders"
    private let store: DiskStore
    private let logger = Logger(subsystem: appID, category: "reminders")

    init(store: DiskStore, test: Bool = false) {
        self.store = store
        self.test = test
        super.init()
    }
    #else

    init(test: Bool = false) {
        self.test = test
        super.init()
    }
    #endif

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

    static func scheduleRequests(_ list: [[String: Any]], now: Date, prefix: String = prefix,
                                 limit: Int = platformLimit) throws -> [UNNotificationRequest] {
        var seen = Set<String>()
        return try list.compactMap { values -> (Date, Notice)? in
            guard let timestamp = values["at"] as? String, let date = SchoolTime.parse(timestamp) else {
                throw HostFailure.invalid("notification timestamp")
            }
            let notice = try Notice(values)
            return date > now ? (date, notice) : nil
        }.sorted { $0.0 < $1.0 }.filter { seen.insert($0.1.id).inserted }.prefix(limit).map { date, notice in
            let units: Set<Calendar.Component> = [.calendar, .timeZone, .year, .month, .day, .hour, .minute, .second]
            let parts = SchoolTime.calendar.dateComponents(units, from: date)
            return UNNotificationRequest(identifier: prefix + notice.id, content: notice.content,
                                         trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false))
        }
    }

    nonisolated private static let platformLimit = {
        #if os(iOS)
        64
        #else
        Int.max
        #endif
    }()

    func schedule(_ list: [[String: Any]]) async throws {
        let prefix = schedulePrefix
        let requests = try Self.scheduleRequests(list, now: .now, prefix: prefix, limit: .max)
        try await enqueue {
            #if os(iOS)
            try await self.store.set("notification-plan", list, encrypted: true)
            try await self.apply(requests, replace: true)
            #else
            let center = UNUserNotificationCenter.current()
            let next = Set(requests.map(\.identifier))
            let obsolete = await center.pendingNotificationRequests().map(\.identifier)
                .filter { $0.hasPrefix(prefix) && !next.contains($0) }
            center.removePendingNotificationRequests(withIdentifiers: obsolete)
            for request in requests { try await self.add(request) }
            #endif
        }
    }

    private func enqueue(_ work: @escaping @MainActor () async throws -> Void) async throws {
        let previous = replacement
        let task = Task { @MainActor in
            _ = await previous?.result
            try Task.checkCancellation()
            try await work()
        }
        replacement = task
        try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
    }

    #if os(iOS)
    func registerBackgroundRefresh() {
        guard !test else { return }
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshID, using: .main) { task in
            let operation = Task { @MainActor in
                do {
                    try await self.resumeSchedule()
                    task.setTaskCompleted(success: !Task.isCancelled)
                } catch {
                    self.logger.error("Reminder refresh failed: \(error.localizedDescription, privacy: .public)")
                    task.setTaskCompleted(success: false)
                }
            }
            task.expirationHandler = { operation.cancel() }
        }
    }

    func resumeSchedule() async throws {
        try await enqueue {
            let list = try await self.store.get("notification-plan", encrypted: true) as? [[String: Any]] ?? []
            let requests = try Self.scheduleRequests(list, now: .now, prefix: self.schedulePrefix, limit: .max)
            try await self.apply(requests, replace: false)
        }
    }

    private func apply(_ requests: [UNNotificationRequest], replace: Bool) async throws {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests()
        let own = Set(pending.map(\.identifier).filter { $0.hasPrefix(schedulePrefix) })
        let slots = max(0, Self.platformLimit - (pending.count - own.count))
        let granted = try await permission(request: false) == "granted"
        let batch = granted ? Array(requests.prefix(slots)) : []
        let obsolete = own.subtracting(batch.map(\.identifier))
        center.removePendingNotificationRequests(withIdentifiers: Array(obsolete))
        for request in batch where replace || !own.contains(request.identifier) {
            try Task.checkCancellation()
            try await add(request)
        }
        let first = batch.first?.trigger as? UNCalendarNotificationTrigger
        let last = batch.last?.trigger as? UNCalendarNotificationTrigger
        let coverage = last?.nextTriggerDate()?.ISO8601Format() ?? "none"
        logger.notice("Reminders registered=\(batch.count, privacy: .public) coverage_end=\(coverage, privacy: .public)")
        if !test {
            let scheduler = BGTaskScheduler.shared
            if granted && batch.count < requests.count {
                let refresh = BGAppRefreshTaskRequest(identifier: Self.refreshID)
                refresh.earliestBeginDate = first?.nextTriggerDate()?.addingTimeInterval(1)
                do { try scheduler.submit(refresh) }
                catch { logger.info("Background reminder refresh unavailable: \(error.localizedDescription, privacy: .public)") }
            } else {
                scheduler.cancel(taskRequestWithIdentifier: Self.refreshID)
            }
        }
        if !granted && !requests.isEmpty { throw HostFailure("denied", "Notification permission is required") }
    }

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
