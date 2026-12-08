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
    private var replacement: Task<[String: Any], Error>?
    private let store: DiskStore
    private let logger = Logger(subsystem: appID, category: "reminders")
    #if os(iOS)
    static let refreshID = appID + ".reminders"
    #else
    private var refill: Timer?
    #endif

    init(store: DiskStore, test: Bool = false) {
        self.store = store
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

    nonisolated private static let platformLimit = 64

    func schedule(_ list: [[String: Any]]) async throws -> [String: Any] {
        let requests = try Self.scheduleRequests(list, now: .now, prefix: schedulePrefix, limit: .max)
        return try await enqueue {
            try await self.store.set("notification-plan", list, encrypted: true)
            return try await self.apply(requests)
        }
    }

    func clearArchive(snapshots: SnapshotStore) async throws {
        _ = try await enqueue {
            try await self.store.clearAll(snapshots: snapshots)
            return try await self.apply([])
        }
    }

    private func enqueue(_ work: @escaping @MainActor () async throws -> [String: Any]) async throws -> [String: Any] {
        let previous = replacement
        let task = Task { @MainActor in
            _ = await previous?.result
            try Task.checkCancellation()
            return try await work()
        }
        replacement = task
        return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
    }

    #if os(iOS)
    typealias BackgroundRefreshHandler = @MainActor (@escaping (Bool) -> Void) -> Task<Void, Never>

    func registerBackgroundRefresh() {
        guard !test else { return }
        registerBackgroundRefresh({ identifier, handler in
            BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
                let operation = handler(task.setTaskCompleted)
                task.expirationHandler = { operation.cancel() }
            }
        }, arrange: arrangeRefill)
    }

    func registerBackgroundRefresh(_ register: (String, @escaping BackgroundRefreshHandler) -> Void,
                                   arrange: @escaping (Bool, Date?) -> Void) {
        register(Self.refreshID) { complete in
            Task { @MainActor in
                arrange(true, .now.addingTimeInterval(15 * 60))
                do {
                    try await self.resumeSchedule()
                    complete(!Task.isCancelled)
                } catch {
                    self.logger.error("Reminder refresh failed: \(error.localizedDescription, privacy: .public)")
                    complete(false)
                }
            }
        }
    }

    func badge(_ count: Int) async throws {
        do { try await UNUserNotificationCenter.current().setBadgeCount(count) }
        catch let error as UNError where error.code == .notificationsNotAllowed {
            throw HostFailure("denied", error.localizedDescription)
        }
    }
    #endif

    func resumeSchedule() async throws {
        _ = try await enqueue {
            guard let list = try await self.store.get("notification-plan", encrypted: true) as? [[String: Any]] else {
                #if os(macOS)
                // The preceding host version did not persist its registered plan.
                if try await self.store.lastClearGeneration() == nil { return Self.coverage([], total: 0) }
                #endif
                return try await self.apply([])
            }
            let requests = try Self.scheduleRequests(list, now: .now, prefix: self.schedulePrefix, limit: .max)
            return try await self.apply(requests)
        }
    }

    static func coverage(_ batch: [UNNotificationRequest], total: Int) -> [String: Any] {
        let parts = (batch.last?.trigger as? UNCalendarNotificationTrigger)?.dateComponents
        let date = parts.flatMap { SchoolTime.calendar.date(from: $0) }
        let format = Date.ISO8601FormatStyle(timeZone: SchoolTime.zone).year().month().day().time(includingFractionalSeconds: false)
        return ["coveredThrough": date.map(format.format) as Any? ?? null,
                "scheduled": batch.count, "remaining": total - batch.count]
    }

    static func missingRequests(_ batch: [UNNotificationRequest], pending: [UNNotificationRequest]) -> [UNNotificationRequest] {
        let registered = Dictionary(uniqueKeysWithValues: pending.map { ($0.identifier, $0) })
        return batch.filter { request in
            guard let existing = registered[request.identifier] else { return true }
            return !matches(request, existing)
        }
    }

    private static func matches(_ expected: UNNotificationRequest, _ actual: UNNotificationRequest) -> Bool {
        guard let expectedDate = expected.trigger as? UNCalendarNotificationTrigger,
              let actualDate = actual.trigger as? UNCalendarNotificationTrigger else { return false }
        let before = expected.content
        let after = actual.content
        return expectedDate.dateComponents == actualDate.dateComponents &&
            expectedDate.repeats == actualDate.repeats &&
            before.title == after.title && before.subtitle == after.subtitle && before.body == after.body &&
            before.threadIdentifier == after.threadIdentifier && before.categoryIdentifier == after.categoryIdentifier &&
            before.sound == after.sound && before.badge == after.badge &&
            (before.userInfo as NSDictionary) == (after.userInfo as NSDictionary)
    }

    private func apply(_ requests: [UNNotificationRequest]) async throws -> [String: Any] {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests()
        let own = Set(pending.map(\.identifier).filter { $0.hasPrefix(schedulePrefix) })
        let slots = max(0, Self.platformLimit - (pending.count - own.count))
        let granted = try await permission(request: false) == "granted"
        let batch = granted ? Array(requests.prefix(slots)) : []
        let obsolete = own.subtracting(batch.map(\.identifier))
        center.removePendingNotificationRequests(withIdentifiers: Array(obsolete))
        for request in Self.missingRequests(batch, pending: pending) {
            try Task.checkCancellation()
            try await add(request)
        }
        try Task.checkCancellation()
        let registered = await center.pendingNotificationRequests()
        let missing = Set(Self.missingRequests(batch, pending: registered).map(\.identifier))
        let confirmed = batch.filter { !missing.contains($0.identifier) }
        let result = Self.coverage(confirmed, total: requests.count)
        let coverage = result["coveredThrough"] as? String ?? "none"
        logger.notice("Reminders registered=\(confirmed.count, privacy: .public) coverage_end=\(coverage, privacy: .public)")
        let nextSlot = registered.compactMap { ($0.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate() }.min()
        try Task.checkCancellation()
        arrangeRefill(granted && confirmed.count < requests.count, at: nextSlot?.addingTimeInterval(1))
        if !granted && !requests.isEmpty { throw HostFailure("denied", "Notification permission is required") }
        return result
    }

    private func arrangeRefill(_ needed: Bool, at date: Date?) {
        guard !test else { return }
        #if os(iOS)
        let scheduler = BGTaskScheduler.shared
        if needed {
            let refresh = BGAppRefreshTaskRequest(identifier: Self.refreshID)
            refresh.earliestBeginDate = date
            do { try scheduler.submit(refresh) }
            catch { logger.info("Background reminder refresh unavailable: \(error.localizedDescription, privacy: .public)") }
        } else {
            scheduler.cancel(taskRequestWithIdentifier: Self.refreshID)
        }
        #else
        refill?.invalidate()
        if needed, let date {
            let timer = Timer(fire: date, interval: 0, repeats: false) { [weak self] _ in
                Task { @MainActor [weak self] in try await self?.resumeSchedule() }
            }
            RunLoop.main.add(timer, forMode: .common)
            refill = timer
        }
        #endif
    }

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
