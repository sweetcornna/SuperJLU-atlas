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
    public static let bg = SJDynamic(light: SJRGBA(0xF4F2EC), dark: SJRGBA(0x252421))
    public static let bgSunken = SJDynamic(light: SJRGBA(0xECE9E1), dark: SJRGBA(0x1D1C1A))
    public static let surface = SJDynamic(light: SJRGBA(0xFBFAF7), dark: SJRGBA(0x2D2C29))
    public static let surfaceRaised = SJDynamic(light: SJRGBA(0xFFFFFF), dark: SJRGBA(0x363430))
    public static let line = SJDynamic(light: SJRGBA(0xE2DDD2), dark: SJRGBA(0x3D3B37))
    public static let lineStrong = SJDynamic(light: SJRGBA(0xCDC7BA), dark: SJRGBA(0x524F49))
    public static let control = SJDynamic(light: SJRGBA(0x8A8478), dark: SJRGBA(0x837E75))
    public static let ink = SJDynamic(light: SJRGBA(0x1F1D1A), dark: SJRGBA(0xF2EFE8))
    public static let ink2 = SJDynamic(light: SJRGBA(0x57534B), dark: SJRGBA(0xC4BFB4))
    public static let ink3 = SJDynamic(light: SJRGBA(0x6B675F), dark: SJRGBA(0xA6A197))
    public static let accent = SJDynamic(light: SJRGBA(0xA94B28), dark: SJRGBA(0xE3936F))
    public static let accentFill = SJDynamic(light: SJRGBA(0xB4532F), dark: SJRGBA(0xD47B55))
    public static let accentFillPress = SJDynamic(light: SJRGBA(0x9C4523), dark: SJRGBA(0xC76E49))
    public static let onAccent = SJDynamic(light: SJRGBA(0xFFFFFF), dark: SJRGBA(0x1F1D1A))
    public static let accentSoft = SJDynamic(light: SJRGBA(0xF4E6DE), dark: SJRGBA(0x43302A))
    public static let focus = SJDynamic(light: SJRGBA(0xB4532F), dark: SJRGBA(0xE3936F))
    public static let ok = SJDynamic(light: SJRGBA(0x2B734A), dark: SJRGBA(0x7CC398))
    public static let okSoft = SJDynamic(light: SJRGBA(0xE2EEE5), dark: SJRGBA(0x21342A))
    public static let warn = SJDynamic(light: SJRGBA(0x8F5C08), dark: SJRGBA(0xE2B25C))
    public static let warnSoft = SJDynamic(light: SJRGBA(0xF5E9D2), dark: SJRGBA(0x3A301C))
    public static let bad = SJDynamic(light: SJRGBA(0xB3261E), dark: SJRGBA(0xF08C80))
    public static let badSoft = SJDynamic(light: SJRGBA(0xF7E0DC), dark: SJRGBA(0x422522))
    public static let info = SJDynamic(light: SJRGBA(0x33669B), dark: SJRGBA(0x8DB4E2))
    public static let infoSoft = SJDynamic(light: SJRGBA(0xE0E9F2), dark: SJRGBA(0x212E3D))
    public static let hover = SJDynamic(light: SJRGBA(0x1F1D1A, alpha: 0.039), dark: SJRGBA(0xFFFFFF, alpha: 0.051))
    public static let press = SJDynamic(light: SJRGBA(0x1F1D1A, alpha: 0.078), dark: SJRGBA(0xFFFFFF, alpha: 0.09))
    public static let scrim = SJDynamic(light: SJRGBA(0x1F1D1A, alpha: 0.349), dark: SJRGBA(0x000000, alpha: 0.549))
    public static let cancelledBg = SJDynamic(light: SJRGBA(0xECE9E1), dark: SJRGBA(0x33322F))
    public static let cancelledInk = SJDynamic(light: SJRGBA(0x6B675F), dark: SJRGBA(0xA39E94))
    public static let today = SJDynamic(light: SJRGBA(0xB4532F, alpha: 0.071), dark: SJRGBA(0xE3936F, alpha: 0.102))
    public static let nowLine = SJDynamic(light: SJRGBA(0xB4532F), dark: SJRGBA(0xE3936F))
    public static let skeleton = SJDynamic(light: SJRGBA(0xE9E5DC), dark: SJRGBA(0x34332F))
    public static let skeletonHi = SJDynamic(light: SJRGBA(0xF4F1EB), dark: SJRGBA(0x3D3B37))
    public static let glass = SJDynamic(light: SJRGBA(0xFBFAF7, alpha: 0.863), dark: SJRGBA(0x2D2C29, alpha: 0.863))
    public static let glassBorder = SJDynamic(light: SJRGBA(0x1F1D1A, alpha: 0.078), dark: SJRGBA(0xFFFFFF, alpha: 0.102))
    /// 课程色板（键 c0…c11 与 WidgetSnapshot.sessions[].color 对应）。
    public static let course: [SJCourseColor] = [
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xE0ECFD), dark: SJRGBA(0x2B394C)), ink: SJDynamic(light: SJRGBA(0x284972), dark: SJRGBA(0xC8E0FF)), bar: SJDynamic(light: SJRGBA(0x4E82C3), dark: SJRGBA(0x77A7E5))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xFBE6DD), dark: SJRGBA(0x493227)), ink: SJDynamic(light: SJRGBA(0x6A3820), dark: SJRGBA(0xFCD4C3)), bar: SJDynamic(light: SJRGBA(0xB86842), dark: SJRGBA(0xDB8F6C))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xDCF1E7), dark: SJRGBA(0x243E33)), ink: SJDynamic(light: SJRGBA(0x0A553D), dark: SJRGBA(0xC0E9D6)), bar: SJDynamic(light: SJRGBA(0x25956F), dark: SJRGBA(0x5DB994))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xF2E6F7), dark: SJRGBA(0x3F3246)), ink: SJDynamic(light: SJRGBA(0x583965), dark: SJRGBA(0xEBD5F5)), bar: SJDynamic(light: SJRGBA(0x9A6AAF), dark: SJRGBA(0xBD90D2))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xEDEDD9), dark: SJRGBA(0x3B3922)), ink: SJDynamic(light: SJRGBA(0x4E4A09), dark: SJRGBA(0xE2E0BB)), bar: SJDynamic(light: SJRGBA(0x8B8321), dark: SJRGBA(0xAEA856))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xFCE5E5), dark: SJRGBA(0x4A3032)), ink: SJDynamic(light: SJRGBA(0x6C343A), dark: SJRGBA(0xFED1D3)), bar: SJDynamic(light: SJRGBA(0xBA616A), dark: SJRGBA(0xDE898F))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xD8F1F0), dark: SJRGBA(0x1E3E3E)), ink: SJDynamic(light: SJRGBA(0x005455), dark: SJRGBA(0xB8E9E8)), bar: SJDynamic(light: SJRGBA(0x009595), dark: SJRGBA(0x40B9B9))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xF6E9D9), dark: SJRGBA(0x443521)), ink: SJDynamic(light: SJRGBA(0x604008), dark: SJRGBA(0xF2DABA)), bar: SJDynamic(light: SJRGBA(0xA87520), dark: SJRGBA(0xCB9B55))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xE9E9FD), dark: SJRGBA(0x36354B)), ink: SJDynamic(light: SJRGBA(0x444171), dark: SJRGBA(0xDADAFF)), bar: SJDynamic(light: SJRGBA(0x7A75C2), dark: SJRGBA(0x9E9BE4))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xE4EFDE), dark: SJRGBA(0x2F3C28)), ink: SJDynamic(light: SJRGBA(0x345123), dark: SJRGBA(0xD0E6C5)), bar: SJDynamic(light: SJRGBA(0x618F46), dark: SJRGBA(0x88B370))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xF9E5EF), dark: SJRGBA(0x46303C)), ink: SJDynamic(light: SJRGBA(0x663551), dark: SJRGBA(0xF8D1E6)), bar: SJDynamic(light: SJRGBA(0xB06290), dark: SJRGBA(0xD489B4))),
        SJCourseColor(bg: SJDynamic(light: SJRGBA(0xDAEFF8), dark: SJRGBA(0x213C47)), ink: SJDynamic(light: SJRGBA(0x005068), dark: SJRGBA(0xBCE6F7)), bar: SJDynamic(light: SJRGBA(0x008EB4), dark: SJRGBA(0x50B2D6)))
    ]
    /// "c3" → 第 3 号课程色；未知键回落到 c0。
    public static func course(_ key: String) -> SJCourseColor {
        if key.hasPrefix("c"), let i = Int(key.dropFirst()), course.indices.contains(i) { return course[i] }
        return course[0]
    }
}

public enum SJType {
    public enum Mobile {
        public static let largeTitle = SJTypeStyle(size: 34, lineHeight: 40, weight: 600, serif: true)
        public static let title1 = SJTypeStyle(size: 26, lineHeight: 32, weight: 600, serif: true)
        public static let title2 = SJTypeStyle(size: 21, lineHeight: 27, weight: 600, serif: true)
        public static let title3 = SJTypeStyle(size: 17, lineHeight: 22, weight: 600, serif: false)
        public static let body = SJTypeStyle(size: 15, lineHeight: 22, weight: 400, serif: false)
        public static let callout = SJTypeStyle(size: 14, lineHeight: 20, weight: 400, serif: false)
        public static let subhead = SJTypeStyle(size: 13, lineHeight: 18, weight: 400, serif: false)
        public static let footnote = SJTypeStyle(size: 12, lineHeight: 16, weight: 400, serif: false)
        public static let caption = SJTypeStyle(size: 11, lineHeight: 14, weight: 500, serif: false)
        public static let display = SJTypeStyle(size: 56, lineHeight: 60, weight: 600, serif: true)
    }
    public enum Desktop {
        public static let largeTitle = SJTypeStyle(size: 30, lineHeight: 36, weight: 600, serif: true)
        public static let title1 = SJTypeStyle(size: 26, lineHeight: 32, weight: 600, serif: true)
        public static let title2 = SJTypeStyle(size: 20, lineHeight: 26, weight: 600, serif: true)
        public static let title3 = SJTypeStyle(size: 15, lineHeight: 20, weight: 600, serif: false)
        public static let body = SJTypeStyle(size: 14, lineHeight: 20, weight: 400, serif: false)
        public static let callout = SJTypeStyle(size: 13, lineHeight: 18, weight: 400, serif: false)
        public static let subhead = SJTypeStyle(size: 12, lineHeight: 16, weight: 400, serif: false)
        public static let footnote = SJTypeStyle(size: 11.5, lineHeight: 15, weight: 400, serif: false)
        public static let caption = SJTypeStyle(size: 11, lineHeight: 14, weight: 500, serif: false)
        public static let display = SJTypeStyle(size: 48, lineHeight: 52, weight: 600, serif: true)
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
    public static let field: Double = 14
    public static let lg: Double = 18
    public static let xl: Double = 20
    public static let sheet: Double = 28
    public static let pill: Double = 999
}

public enum SJLayout {
    public static let tabBarIos: Double = 58
    public static let tabBarAndroid: Double = 64
    public static let sidebar: Double = 240
    public static let sidebarCompact: Double = 72
    public static let titleBar: Double = 52
    public static let contentMax: Double = 1080
    public static let sheetMax: Double = 560
    public static let windowMinWidth: Double = 720
    public static let windowMinHeight: Double = 520
    public static let wideBreakpoint: Double = 760
    public static let hitTarget: Double = 44
    public static let hitTargetAndroid: Double = 48
    public static let gridPeriodCol: Double = 34
    public static let gridRow: Double = 56
    public static let gridRowCompact: Double = 50
    public static let gridHeader: Double = 44
    public static let cardPad: Double = 18
    public static let cardPadDesktop: Double = 24
    public static let sectionGap: Double = 24
    public static let rowMinHeight: Double = 52
    public static let rowMinHeightDesktop: Double = 44
    public static let navBarIos: Double = 44
    public static let navBarAndroid: Double = 64
    public static let navBarDesktop: Double = 52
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
