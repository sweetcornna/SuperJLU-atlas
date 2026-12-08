import Foundation

enum WidgetWords {
    private static let words = try! JSONDecoder().decode(
        [String: String].self, from: Data(contentsOf: Bundle.main.url(forResource: "widget-strings", withExtension: "json")!)
    )

    static subscript(key: String) -> String { words[key]! }

    static func empty(_ snapshot: ScheduleSnapshot?, today: [ScheduleSnapshot.Session], at date: Date) -> String {
        if snapshot?.isExpired(at: date) == true { return "打开 SuperJLU 更新课表" }
        guard snapshot?.termStart != nil else { return "还没有课表" }
        return today.isEmpty ? Self["noClassToday"] : Self["doneToday"]
    }

    static func courseColor(_ session: ScheduleSnapshot.Session) -> SJCourseColor {
        if let key = session.color, key.hasPrefix("c"), let index = Int(key.dropFirst()),
           SJColor.course.indices.contains(index) {
            return SJColor.course[index]
        }
        let hash = session.title.utf16.reduce(UInt32(2166136261)) { ($0 ^ UInt32($1)) &* 16777619 }
        return SJColor.course[Int(hash) % SJColor.course.count]
    }

    static let clock = Date.FormatStyle(
        locale: Locale(identifier: "zh_CN"), calendar: SchoolTime.calendar, timeZone: SchoolTime.zone
    ).hour(.twoDigits(amPM: .omitted)).minute(.twoDigits)

    static let date = Date.FormatStyle(
        locale: Locale(identifier: "zh_CN"), calendar: SchoolTime.calendar, timeZone: SchoolTime.zone
    ).month(.defaultDigits).day(.defaultDigits)
}
