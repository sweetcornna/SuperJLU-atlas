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
        if let value = values["expiresAt"] {
            guard let timestamp = value as? String, let date = SchoolTime.parse(timestamp) else {
                throw HostFailure.invalid("notification expiration")
            }
            content.userInfo["expiresAt"] = date.timeIntervalSince1970
        }
        self.id = id
        self.content = content
    }
}

private extension UNNotificationContent {
    func hasExpired(at now: Date) -> Bool {
        guard let expiresAt = userInfo["expiresAt"] as? TimeInterval else { return false }
        return expiresAt <= now.timeIntervalSince1970
    }
}

struct NotificationDeliveryCenter {
    var pending: () async -> [UNNotificationRequest]
    var delivered: () async -> [UNNotificationRequest]
    var granted: () async -> Bool
    var add: (UNNotificationRequest, @escaping (Error?) -> Void) -> Void
    var remove: ([String]) -> Void

    static var system: Self {
        let center = UNUserNotificationCenter.current()
        return Self(pending: { await center.pendingNotificationRequests() },
                    delivered: { await center.deliveredNotifications().map(\.request) },
                    granted: {
                        switch await center.notificationSettings().authorizationStatus {
                        case .authorized, .provisional, .ephemeral: return true
                        default: return false
                        }
                    },
                    add: { center.add($0, withCompletionHandler: $1) },
                    remove: {
                        center.removePendingNotificationRequests(withIdentifiers: $0)
                        center.removeDeliveredNotifications(withIdentifiers: $0)
                    })
    }
}

@MainActor
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    private let test: Bool
    private var legacySchedulePrefix: String { test ? "superjlu.test.schedule." : "superjlu.schedule." }
    private var showPrefix: String { test ? "superjlu.test.show." : "superjlu.show." }
    var event: (([String: Any]) -> Void)?
    private var replacement: Task<[String: Any], Error>?
    private let store: DiskStore
    private let injectedCenter: NotificationDeliveryCenter?
    private let now: () -> Date
    private lazy var center = injectedCenter ?? .system
    private let logger = Logger(subsystem: appID, category: "reminders")
    #if os(iOS)
    static let refreshID = appID + ".reminders"
    #else
    private var refill: Timer?
    #endif

    init(store: DiskStore, test: Bool = false, center: NotificationDeliveryCenter? = nil, now: @escaping () -> Date = { .now }) {
        self.store = store
        self.test = test
        injectedCenter = center
        self.now = now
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

    private struct ScheduledNotice {
        let at: Date
        let notice: Notice

        var request: UNNotificationRequest {
            let units: Set<Calendar.Component> = [.calendar, .timeZone, .year, .month, .day, .hour, .minute, .second]
            let parts = SchoolTime.calendar.dateComponents(units, from: at)
            return UNNotificationRequest(identifier: notice.id, content: notice.content,
                                         trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false))
        }
    }

    private static func scheduleEntries(_ list: [[String: Any]], now: Date) throws -> [ScheduledNotice] {
        var seen = Set<String>()
        return try list.compactMap { values -> ScheduledNotice? in
            guard let timestamp = values["at"] as? String, let date = SchoolTime.parse(timestamp) else {
                throw HostFailure.invalid("notification timestamp")
            }
            let notice = try Notice(values)
            if notice.content.hasExpired(at: now) { return nil }
            return ScheduledNotice(at: date, notice: notice)
        }.sorted { $0.at < $1.at }.filter { seen.insert($0.notice.id).inserted }
    }

    static func scheduleRequests(_ list: [[String: Any]], now: Date,
                                 limit: Int = platformLimit) throws -> [UNNotificationRequest] {
        try scheduleEntries(list, now: now).filter { $0.at > now }.prefix(limit).map(\.request)
    }

    nonisolated private static let platformLimit = 64

    func schedule(_ list: [[String: Any]], basis: Int?) async throws -> [String: Any] {
        _ = try Self.scheduleEntries(list, now: now())
        try await store.publishNotificationPlan(list, basis: basis)
        return try await enqueue { try await self.reconcile() }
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
        _ = try await enqueue { try await self.reconcile() }
    }

    private func reconcile() async throws -> [String: Any] {
        while true {
            try Task.checkCancellation()
            let plan = try await store.notificationPlan()
            if let result = try await apply(plan) { return result }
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

    private func apply(_ plan: DiskStore.NotificationPlan) async throws -> [String: Any]? {
        let center = center
        let pending = await center.pending()
        let delivered = await center.delivered()
        let time = now()
        let entries = try Self.scheduleEntries(plan.list, now: time)
        let active = Set(entries.map(\.notice.id))
        let due = Set(entries.filter { $0.at <= time }.map(\.notice.id))
        let requests = entries.filter { $0.at > time }.map(\.request)
        let own = pending.count { plan.registrations[$0.identifier] != nil || $0.identifier.hasPrefix(legacySchedulePrefix) }
        let observed = (pending + delivered).filter {
            plan.registrations[$0.identifier] != nil || $0.identifier.hasPrefix(legacySchedulePrefix) || $0.identifier.hasPrefix(showPrefix)
        }
        let expired = Set(observed.filter { $0.content.hasExpired(at: time) }.map(\.identifier))
        // A due reminder stays with the system only if we previously registered it and it is still pending.
        let late = pending.map(\.identifier).filter { id in plan.registrations[id].map(due.contains) == true }
            .filter { !expired.contains($0) }
        let displayed = delivered.map(\.identifier).filter { id in plan.registrations[id].map(active.contains) == true }
        let slots = max(0, Self.platformLimit - (pending.count - own) - late.count)
        let granted = requests.isEmpty ? true : await center.granted()
        let batch = granted ? Array(requests.prefix(slots)) : []
        let keep = Set(batch.map(\.identifier)).union(late).union(displayed).subtracting(expired)
        guard try await store.reconcileNotifications(plan, keep: keep, observed: Set(observed.map(\.identifier)), expired: expired,
                                                     remove: center.remove) else { return nil }
        let existing = pending.filter { plan.registrations[$0.identifier] == $0.identifier && !expired.contains($0.identifier) }
        let missingRequests = Self.missingRequests(batch, pending: existing)
        for request in missingRequests {
            try Task.checkCancellation()
            guard try await add(request, epoch: plan.epoch, plan: plan) else { return nil }
        }
        let registered = await center.pending()
        guard try await store.currentPlan(plan) else {
            center.remove(missingRequests.map(\.identifier))
            return nil
        }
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
        let epoch = try await store.notificationEpoch()
        if notice.content.hasExpired(at: now()) { return }
        let cleanup = epoch.cleanup?.uuidString ?? "initial"
        let request = UNNotificationRequest(identifier: showPrefix + "\(epoch.generation).\(cleanup)." + notice.id,
                                            content: notice.content, trigger: nil)
        _ = try await add(request, epoch: epoch)
    }

    private func add(_ request: UNNotificationRequest, epoch: DiskStore.NotificationEpoch,
                     plan: DiskStore.NotificationPlan? = nil) async throws -> Bool {
        let center = center
        let accepted: Bool
        do {
            accepted = try await withCheckedThrowingContinuation { continuation in
                Task {
                    do {
                        let started = try await store.beginNotification(request.identifier, epoch: epoch, plan: plan) {
                            center.add(request) { error in
                                if let error { continuation.resume(throwing: error) }
                                else { continuation.resume(returning: true) }
                            }
                        }
                        if !started { continuation.resume(returning: false) }
                    } catch {
                        continuation.resume(throwing: error)
                    }
                }
            }
        } catch {
            if try await store.permitsNotification(request.identifier) == false {
                if let plan, try await store.currentPlan(plan) == false { return false }
                if try await store.notificationEpoch() != epoch { return false }
            }
            if (error as? UNError)?.code == .notificationsNotAllowed {
                throw HostFailure("denied", error.localizedDescription)
            }
            throw error
        }
        guard accepted else { return false }
        let current: Bool
        if let plan { current = try await store.currentPlan(plan) }
        else { current = try await store.permitsNotification(request.identifier) }
        if !current { center.remove([request.identifier]) }
        return current
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        guard (try? await store.permitsNotification(notification.request.identifier)) == true else { return [] }
        if notification.request.content.hasExpired(at: .now) { return [] }
        return [.list, .banner, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        if let link = response.notification.request.content.userInfo["deepLink"] as? String,
           (try? await store.permitsNotification(response.notification.request.identifier)) == true {
            await MainActor.run { self.event?(["type": "deepLink", "url": link]) }
        }
    }
}
