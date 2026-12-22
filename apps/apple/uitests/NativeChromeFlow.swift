import XCTest

/// 系统标签栏、菜单与提醒框（iOS 26+）：点原生控件，界面要跟着变；没选时界面不动。
final class NativeChromeFlow: XCTestCase {
    @MainActor
    func testTabBarMenuAndAlert() throws {
        guard #available(iOS 26, *) else { throw XCTSkip("系统标签栏从 iOS 26 开始提供") }
        let origin = try XCTUnwrap(ProcessInfo.processInfo.environment["SUPERJLU_SCHOOL_SIMULATOR"])
        let app = XCUIApplication()
        app.launchEnvironment["SUPERJLU_SCHOOL_SIMULATOR"] = origin
        app.launchArguments = ["--school-simulator-e2e"]
        app.launch()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons.element(boundBy: 1)
        let done = app.staticTexts["模拟器验收完成"]
        for _ in 0..<30 where !done.exists { if allow.exists { allow.tap() }; _ = done.waitForExistence(timeout: 1) }
        app.terminate()
        app.launchArguments = []
        app.launch()

        let tabs = app.tabBars.firstMatch, web = app.webViews.firstMatch
        XCTAssertTrue(tabs.waitForExistence(timeout: 15), app.debugDescription)
        attach("tabbar-schedule")

        tabs.buttons["成绩"].tap()
        XCTAssertTrue(web.staticTexts["平均学分绩点"].waitForExistence(timeout: 8))
        attach("grades")
        tabs.buttons["课表"].tap()

        // 菜单：先点外面取消，再选一项
        let more = web.buttons["更多课表操作"], add = app.buttons["添加课程"]
        XCTAssertTrue(more.waitForExistence(timeout: 8))
        more.tap()
        XCTAssertTrue(add.waitForExistence(timeout: 5), app.debugDescription)
        attach("menu")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.7)).tap()
        XCTAssertTrue(add.waitForNonExistence(timeout: 5))
        XCTAssertFalse(web.textFields["课程名"].exists, "没选时不应有动作")
        more.tap()
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        let name = web.textFields["课程名"]
        XCTAssertTrue(name.waitForExistence(timeout: 8))
        XCTAssertFalse(tabs.isHittable, "sheet 打开时标签栏收起")
        if app.keyboards.firstMatch.waitForExistence(timeout: 5) {
            let field = name.frame, keyboard = app.keyboards.firstMatch.frame
            XCTAssertGreaterThan(field.minY, 60, "键盘弹出后输入框不能被顶出屏幕")
            XCTAssertLessThan(field.maxY, keyboard.minY, "也不能被键盘挡住")
        }
        attach("sheet")
        web.buttons["关闭"].firstMatch.tap()
        XCTAssertTrue(name.waitForNonExistence(timeout: 5))

        // 搜索钮在标签栏右侧
        app.buttons["搜索"].firstMatch.tap()
        XCTAssertTrue(web.buttons["关闭搜索"].waitForExistence(timeout: 8))
        attach("search")
        web.buttons["关闭搜索"].tap()

        // 提醒框：隐藏一门课，点取消
        let course = web.buttons.matching(NSPredicate(format: "label BEGINSWITH '周' AND label CONTAINS '节'")).firstMatch
        XCTAssertTrue(course.waitForExistence(timeout: 8))
        course.tap()
        let hide = web.buttons.matching(NSPredicate(format: "label CONTAINS '所有周' OR label CONTAINS '隐藏这门课'")).firstMatch
        XCTAssertTrue(hide.waitForExistence(timeout: 8), app.debugDescription)
        hide.tap()
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: 5), app.debugDescription)
        attach("alert")
        alert.buttons["取消"].tap()
        XCTAssertTrue(alert.waitForNonExistence(timeout: 5))
        XCTAssertTrue(hide.exists, "取消后留在原来的 sheet")
    }

    private func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
