// 由 packages/design/scripts/gen.mjs 从 tokens.json 生成，勿手改。
// SwiftUI 动态颜色（浅/深自动切换）、字阶、间距、圆角、动效常量。Widget 与 App 共用。
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

public struct SJRGBA: Sendable, Equatable {
    public let red: Double, green: Double, blue: Double, alpha: Double
    public init(_ hex: UInt32, alpha: Double = 1) {
        red = Double((hex >> 16) & 0xFF) / 255
        green = Double((hex >> 8) & 0xFF) / 255
        blue = Double(hex & 0xFF) / 255
        self.alpha = alpha
    }
    public var color: Color { Color(.sRGB, red: red, green: green, blue: blue, opacity: alpha) }
}

public struct SJDynamic: Sendable, Equatable {
    public let light: SJRGBA, dark: SJRGBA
    public func resolve(dark isDark: Bool) -> SJRGBA { isDark ? dark : light }
    /// 随系统外观自动切换的 SwiftUI Color。
    public var color: Color {
        #if canImport(UIKit)
        let l = light, d = dark
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
            ? UIColor(red: d.red, green: d.green, blue: d.blue, alpha: d.alpha)
            : UIColor(red: l.red, green: l.green, blue: l.blue, alpha: l.alpha) })
        #elseif canImport(AppKit)
        let l = light, d = dark
        return Color(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                ? NSColor(srgbRed: d.red, green: d.green, blue: d.blue, alpha: d.alpha)
                : NSColor(srgbRed: l.red, green: l.green, blue: l.blue, alpha: l.alpha) })
        #else
        return light.color
        #endif
    }
}

public struct SJCourseColor: Sendable, Equatable { public let bg: SJDynamic, ink: SJDynamic, bar: SJDynamic }

public struct SJTypeStyle: Sendable, Equatable {
    public let size: Double, lineHeight: Double, weight: Int, serif: Bool
    public var font: Font {
        let w: Font.Weight = weight >= 700 ? .bold : weight >= 600 ? .semibold : weight >= 500 ? .medium : .regular
        return .system(size: size, weight: w, design: serif ? .serif : .default)
    }
}

public enum SJColor {
    public static let bg = SJDynamic(light: SJRGBA(0xFFFFFF), dark: SJRGBA(0x121212))
    public static let bgSunken = SJDynamic(light: SJRGBA(0xF3F3F3), dark: SJRGBA(0x282828))
    public static let surface = SJDynamic(light: SJRGBA(0xF9F9F9), dark: SJRGBA(0x1C1C1C))
    public static let surfaceRaised = SJDynamic(light: SJRGBA(0xFFFFFF), dark: SJRGBA(0x212121))
    public static let line = SJDynamic(light: SJRGBA(0xE3E3E3), dark: SJRGBA(0x303030))
    public static let lineStrong = SJDynamic(light: SJRGBA(0xCDCDCD), dark: SJRGBA(0x4F4F4F))
    public static let control = SJDynamic(light: SJRGBA(0x868686), dark: SJRGBA(0x8F8F8F))
    public static let ink = SJDynamic(light: SJRGBA(0x0D0D0D), dark: SJRGBA(0xFFFFFF))
    public static let ink2 = SJDynamic(light: SJRGBA(0x4F4F4F), dark: SJRGBA(0xCDCDCD))
    public static let ink3 = SJDynamic(light: SJRGBA(0x6B6B6B), dark: SJRGBA(0xAFAFAF))
    public static let accent = SJDynamic(light: SJRGBA(0x0169CC), dark: SJRGBA(0x66B5FF))
    public static let accentFill = SJDynamic(light: SJRGBA(0x0D0D0D), dark: SJRGBA(0xFFFFFF))
    public static let accentFillPress = SJDynamic(light: SJRGBA(0x303030), dark: SJRGBA(0xCDCDCD))
    public static let onAccent = SJDynamic(light: SJRGBA(0xFFFFFF), dark: SJRGBA(0x0D0D0D))
    public static let accentSoft = SJDynamic(light: SJRGBA(0xE5F3FF), dark: SJRGBA(0x013566))
    public static let focus = SJDynamic(light: SJRGBA(0x0285FF), dark: SJRGBA(0x339CFF))
    public static let ok = SJDynamic(light: SJRGBA(0x00692A), dark: SJRGBA(0x66D492))
    public static let okSoft = SJDynamic(light: SJRGBA(0xD9F4E4), dark: SJRGBA(0x004F1F))
    public static let warn = SJDynamic(light: SJRGBA(0x6E5400), dark: SJRGBA(0xFFD240))
    public static let warnSoft = SJDynamic(light: SJRGBA(0xFFF6D9), dark: SJRGBA(0x4D3B00))
    public static let bad = SJDynamic(light: SJRGBA(0xBA2623), dark: SJRGBA(0xFFA4A2))
    public static let badSoft = SJDynamic(light: SJRGBA(0xFFF0F0), dark: SJRGBA(0x4D100E))
    public static let info = SJDynamic(light: SJRGBA(0x0169CC), dark: SJRGBA(0x66B5FF))
    public static let infoSoft = SJDynamic(light: SJRGBA(0xE5F3FF), dark: SJRGBA(0x013566))
    public static let hover = SJDynamic(light: SJRGBA(0x0D0D0D, alpha: 0.039), dark: SJRGBA(0xFFFFFF, alpha: 0.059))
    public static let press = SJDynamic(light: SJRGBA(0x0D0D0D, alpha: 0.078), dark: SJRGBA(0xFFFFFF, alpha: 0.122))
    public static let scrim = SJDynamic(light: SJRGBA(0x000000, alpha: 0.302), dark: SJRGBA(0x000000, alpha: 0.6))
    public static let cancelledBg = SJDynamic(light: SJRGBA(0xF3F3F3), dark: SJRGBA(0x282828))
    public static let cancelledInk = SJDynamic(light: SJRGBA(0x6B6B6B), dark: SJRGBA(0xAFAFAF))
    public static let today = SJDynamic(light: SJRGBA(0x0D0D0D, alpha: 0.031), dark: SJRGBA(0xFFFFFF, alpha: 0.039))
    public static let nowLine = SJDynamic(light: SJRGBA(0x0285FF), dark: SJRGBA(0x339CFF))
    public static let skeleton = SJDynamic(light: SJRGBA(0xEDEDED), dark: SJRGBA(0x232323))
    public static let skeletonHi = SJDynamic(light: SJRGBA(0xF9F9F9), dark: SJRGBA(0x303030))
    public static let glass = SJDynamic(light: SJRGBA(0xFFFFFF, alpha: 0.878), dark: SJRGBA(0x212121, alpha: 0.878))
    public static let glassBorder = SJDynamic(light: SJRGBA(0x0D0D0D, alpha: 0.078), dark: SJRGBA(0xFFFFFF, alpha: 0.102))
    /// 课程色板（键 c0…c11 与 WidgetSnapshot.sessions[].color 对应）。
    public static let course: [SJCourseColor] = [
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xE2EEFF), dark: SJRGBA(0x203653)), ink: SJDynamic(light: SJRGBA(0x183D6B), dark: SJRGBA(0xD7E8FE)), bar: SJDynamic(light: SJRGBA(0x4087DE), dark: SJRGBA(0x7AB4FE))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xFEE8DE), dark: SJRGBA(0x4E2B1B)), ink: SJDynamic(light: SJRGBA(0x622B0D), dark: SJRGBA(0xFFDED0)), bar: SJDynamic(light: SJRGBA(0xCD632D), dark: SJRGBA(0xF2966C))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xD6F5E7), dark: SJRGBA(0x113F2E)), ink: SJDynamic(light: SJRGBA(0x004933), dark: SJRGBA(0xCCF0DF)), bar: SJDynamic(light: SJRGBA(0x029E72), dark: SJRGBA(0x55CA9D))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xF7E6FF), dark: SJRGBA(0x412C4A)), ink: SJDynamic(light: SJRGBA(0x4F2C5D), dark: SJRGBA(0xF2DEFB)), bar: SJDynamic(light: SJRGBA(0xA867C3), dark: SJRGBA(0xCF98E8))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xF0EFD2), dark: SJRGBA(0x3A370F)), ink: SJDynamic(light: SJRGBA(0x433F01), dark: SJRGBA(0xEAE9C6)), bar: SJDynamic(light: SJRGBA(0x928A07), dark: SJRGBA(0xBDB54E))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xFEE6E7), dark: SJRGBA(0x4F282C)), ink: SJDynamic(light: SJRGBA(0x64262E), dark: SJRGBA(0xFEDDDE)), bar: SJDynamic(light: SJRGBA(0xD05A69), dark: SJRGBA(0xF68F97))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xD1F5F5), dark: SJRGBA(0x013E3E)), ink: SJDynamic(light: SJRGBA(0x004747), dark: SJRGBA(0xC5F0EF)), bar: SJDynamic(light: SJRGBA(0x009A9A), dark: SJRGBA(0x21C9CA))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xFCEAD1), dark: SJRGBA(0x47310E)), ink: SJDynamic(light: SJRGBA(0x543600), dark: SJRGBA(0xF8E3C6)), bar: SJDynamic(light: SJRGBA(0xB37903), dark: SJRGBA(0xDFA54D))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xEAEBFE), dark: SJRGBA(0x323152)), ink: SJDynamic(light: SJRGBA(0x39346A), dark: SJRGBA(0xE3E3FF)), bar: SJDynamic(light: SJRGBA(0x7F76DC), dark: SJRGBA(0xA9A5FD))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xE2F3DA), dark: SJRGBA(0x283C1D)), ink: SJDynamic(light: SJRGBA(0x274710), dark: SJRGBA(0xDAEED0)), bar: SJDynamic(light: SJRGBA(0x5C9932), dark: SJRGBA(0x8EC370))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xFFE4F2), dark: SJRGBA(0x4A293C)), ink: SJDynamic(light: SJRGBA(0x5D2748), dark: SJRGBA(0xFEDBED)), bar: SJDynamic(light: SJRGBA(0xC35C9B), dark: SJRGBA(0xE990C3))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xD6F2FE), dark: SJRGBA(0x083B4C)), ink: SJDynamic(light: SJRGBA(0x004458), dark: SJRGBA(0xC7EDFD)), bar: SJDynamic(light: SJRGBA(0x0994BA), dark: SJRGBA(0x41C1ED)))
    ]
    /// "c3" → 第 3 号课程色；未知键回落到 c0。
    public static func course(_ key: String) -> SJCourseColor {
        if key.hasPrefix("c"), let i = Int(key.dropFirst()), course.indices.contains(i) { return course[i] }
        return course[0]
    }
}

public enum SJType {
    public enum Mobile {
        public static let largeTitle = SJTypeStyle(size: 24, lineHeight: 30, weight: 600, serif: false)
        public static let title1 = SJTypeStyle(size: 28, lineHeight: 34, weight: 600, serif: false)
        public static let title2 = SJTypeStyle(size: 22, lineHeight: 28, weight: 600, serif: false)
        public static let title3 = SJTypeStyle(size: 17, lineHeight: 24, weight: 600, serif: false)
        public static let body = SJTypeStyle(size: 16, lineHeight: 24, weight: 400, serif: false)
        public static let callout = SJTypeStyle(size: 15, lineHeight: 22, weight: 400, serif: false)
        public static let subhead = SJTypeStyle(size: 14, lineHeight: 20, weight: 400, serif: false)
        public static let footnote = SJTypeStyle(size: 13, lineHeight: 18, weight: 400, serif: false)
        public static let caption = SJTypeStyle(size: 12, lineHeight: 16, weight: 500, serif: false)
        public static let display = SJTypeStyle(size: 64, lineHeight: 64, weight: 500, serif: false)
    }
    public enum Desktop {
        public static let largeTitle = SJTypeStyle(size: 22, lineHeight: 28, weight: 600, serif: false)
        public static let title1 = SJTypeStyle(size: 28, lineHeight: 34, weight: 600, serif: false)
        public static let title2 = SJTypeStyle(size: 20, lineHeight: 26, weight: 600, serif: false)
        public static let title3 = SJTypeStyle(size: 16, lineHeight: 22, weight: 600, serif: false)
        public static let body = SJTypeStyle(size: 15, lineHeight: 22, weight: 400, serif: false)
        public static let callout = SJTypeStyle(size: 14, lineHeight: 20, weight: 400, serif: false)
        public static let subhead = SJTypeStyle(size: 13, lineHeight: 18, weight: 400, serif: false)
        public static let footnote = SJTypeStyle(size: 12, lineHeight: 16, weight: 400, serif: false)
        public static let caption = SJTypeStyle(size: 11, lineHeight: 14, weight: 500, serif: false)
        public static let display = SJTypeStyle(size: 64, lineHeight: 64, weight: 500, serif: false)
    }
}

public enum SJSpace {
    public static let s0: Double = 0
    public static let s1: Double = 4
    public static let s2: Double = 8
    public static let s3: Double = 12
    public static let s4: Double = 16
    public static let s5: Double = 20
    public static let s6: Double = 24
    public static let s8: Double = 32
    public static let s10: Double = 40
    public static let s12: Double = 48
    public static let s16: Double = 64
    public static let s0_5: Double = 2
    public static let s1_5: Double = 6
    public static let s2_5: Double = 10
    public static let s3_5: Double = 14
    public static let s4_5: Double = 18
}

public enum SJRadius {
    public static let xs: Double = 6
    public static let sm: Double = 10
    public static let md: Double = 12
    public static let field: Double = 16
    public static let lg: Double = 20
    public static let xl: Double = 24
    public static let sheet: Double = 32
    public static let pill: Double = 999
}

public enum SJLayout {
    public static let tabBarIos: Double = 60
    public static let tabBarAndroid: Double = 64
    public static let sidebar: Double = 256
    public static let sidebarCompact: Double = 72
    public static let titleBar: Double = 52
    public static let contentMax: Double = 1120
    public static let sheetMax: Double = 560
    public static let windowMinWidth: Double = 720
    public static let windowMinHeight: Double = 520
    public static let wideBreakpoint: Double = 760
    public static let hitTarget: Double = 44
    public static let hitTargetAndroid: Double = 48
    public static let gridPeriodCol: Double = 34
    public static let gridRow: Double = 58
    public static let gridRowCompact: Double = 50
    public static let gridHeader: Double = 44
    public static let cardPad: Double = 20
    public static let cardPadDesktop: Double = 24
    public static let sectionGap: Double = 28
    public static let rowMinHeight: Double = 52
    public static let rowMinHeightDesktop: Double = 46
    public static let navBarIos: Double = 56
    public static let navBarAndroid: Double = 60
    public static let navBarDesktop: Double = 64
    public static let edgeSwipe: Double = 24
}

public enum SJMotion {
    public static let instant: Double = 0.08
    public static let fast: Double = 0.14
    public static let base: Double = 0.2
    public static let slow: Double = 0.28
    public static let page: Double = 0.32
    public static let sheet: Double = 0.38
}

/// 弹簧预设（response 秒 / dampingFraction），与 Web UI 同一组数：`.spring(response:dampingFraction:)`。
public enum SJSpring {
    public static let iosNav: (response: Double, dampingFraction: Double) = (0.5, 1)
    public static let iosSheet: (response: Double, dampingFraction: Double) = (0.42, 0.86)
    public static let iosSnap: (response: Double, dampingFraction: Double) = (0.36, 0.9)
    public static let iosFade: (response: Double, dampingFraction: Double) = (0.3, 1)
    public static let androidNav: (response: Double, dampingFraction: Double) = (0.3, 0.9)
    public static let androidSheet: (response: Double, dampingFraction: Double) = (0.36, 0.9)
    public static let androidSnap: (response: Double, dampingFraction: Double) = (0.24, 0.9)
    public static let androidFade: (response: Double, dampingFraction: Double) = (0.16, 1)
    public static let desktopNav: (response: Double, dampingFraction: Double) = (0.28, 1)
    public static let desktopSheet: (response: Double, dampingFraction: Double) = (0.26, 1)
    public static let desktopSnap: (response: Double, dampingFraction: Double) = (0.24, 1)
    public static let desktopFade: (response: Double, dampingFraction: Double) = (0.16, 1)
}

/// 手势与转场的几何参数（比例或 pt），与 Web UI 同一组数。
public enum SJGesture {
    public static let sheetMedium: Double = 0.56
    public static let parallax: Double = 0.3
    public static let androidEnter: Double = 0.15
    public static let androidUnder: Double = 0.1
    public static let desktopEnter: Double = 24
}
