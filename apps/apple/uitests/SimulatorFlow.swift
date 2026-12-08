import XCTest

final class SimulatorFlow: XCTestCase {
    @MainActor
    func testScheduleAndNotificationPermission() throws {
        let origin = try XCTUnwrap(ProcessInfo.processInfo.environment["SUPERJLU_SCHOOL_SIMULATOR"])
        let app = XCUIApplication()
        app.launchEnvironment["SUPERJLU_SCHOOL_SIMULATOR"] = origin
        app.launchArguments = ["--school-simulator-e2e"]
        app.launch()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.alerts.buttons["Allow"]
        let flow = app.staticTexts["模拟器验收完成"]
        let terminal = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in allow.exists || flow.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [terminal], timeout: 15), .completed)
        if allow.exists { allow.tap() }
        XCTAssertTrue(flow.waitForExistence(timeout: 15), app.debugDescription)
        attachScreen("iOS timetable after simulator sync")

        XCUIDevice.shared.press(.home)
        let widget = springboard.icons.matching(NSPredicate(format: "label == %@ AND value == %@", "SuperJLU", "Widget")).firstMatch
        if !widget.exists {
            springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.56, dy: 0.6)).press(forDuration: 1.4)
            let edit = springboard.buttons["Edit"]
            XCTAssertTrue(edit.waitForExistence(timeout: 8), springboard.debugDescription)
            edit.tap()
            springboard.buttons["Add Widget"].tap()
            let search = springboard.searchFields.firstMatch
            XCTAssertTrue(search.waitForExistence(timeout: 8), springboard.debugDescription)
            search.tap()
            search.typeText("SuperJLU")
            springboard.staticTexts["SuperJLU"].firstMatch.tap()
            springboard.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "Add Widget")).firstMatch.tap()
            springboard.buttons["Done"].tap()
        }
        XCTAssertTrue(widget.waitForExistence(timeout: 15), springboard.debugDescription)
        let classStatus = widget.staticTexts.matching(NSPredicate(format: "label IN %@", ["正在上", "下一节"])).firstMatch
        XCTAssertTrue(classStatus.waitForExistence(timeout: 5), widget.debugDescription)
        attachScreen("iOS WidgetKit with simulated schedule")
    }

    private func attachScreen(_ name: String) {
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = name
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }
}
