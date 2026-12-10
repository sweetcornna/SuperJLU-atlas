#!/usr/bin/env node
// SuperJLU 设计令牌生成器（零依赖）。tokens.json + icons/*.svg + assets/brand → generated/**
// 用法：node scripts/gen.mjs          写入 generated/
//       node scripts/gen.mjs --check  只比对，不一致时退出码 1（CI 用）
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compactMark } from './brand.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HEAD = '由 packages/design/scripts/gen.mjs 从 tokens.json 生成，勿手改。';

export const kebab = k => k.replace(/_/g, '-').replace(/[A-Z]/g, m => '-' + m.toLowerCase());
export const snake = k => kebab(k).replace(/-/g, '_');
export function parseHex(h) {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(h);
  if (!m) throw new Error('颜色必须是 #RRGGBB 或 #RRGGBBAA：' + h);
  const n = parseInt(m[1], 16);
  return { rgb: n, r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: m[2] ? parseInt(m[2], 16) : 255 };
}
const cssColor = h => { const c = parseHex(h); return c.a === 255 ? h.toUpperCase() : `rgba(${c.r},${c.g},${c.b},${+(c.a / 255).toFixed(3)})`; };
const androidColor = h => { const c = parseHex(h); return '#' + (c.a === 255 ? '' : c.a.toString(16).padStart(2, '0').toUpperCase()) + h.slice(1, 7).toUpperCase(); };
const hex6 = n => n.toString(16).padStart(6, '0').toUpperCase();
const px = n => (n === 0 ? '0' : n + 'px');
/** motion.spring 去掉注释键。 */
const springs = t => Object.fromEntries(Object.entries(t.motion.spring).filter(([k]) => !k.startsWith('$')));
/** motion.gesture 去掉注释键。 */
const gestures = t => Object.fromEntries(Object.entries(t.motion.gesture).filter(([k]) => !k.startsWith('$')));
export const stiffness = s => Math.round((2 * Math.PI / s.response) ** 2);
const fontStack = list => list.map(f => (/^[a-z-]+$/.test(f) ? f : JSON.stringify(f))).join(',');

/** 课程色板展开为平铺键：c0 / c0Ink / c0Bar … */
export function courseFlat(list) {
  const out = {};
  list.forEach((c, i) => { out['c' + i] = c.bg; out['c' + i + 'Ink'] = c.ink; out['c' + i + 'Bar'] = c.bar; });
  return out;
}

function cssVars(t, mode) {
  const v = [];
  for (const [k, val] of Object.entries(t.color[mode])) v.push(`--${kebab(k)}:${cssColor(val)}`);
  t.course[mode].forEach((c, i) => v.push(`--c${i}:${c.bg}`, `--c${i}-ink:${c.ink}`, `--c${i}-bar:${c.bar}`));
  for (const [k, val] of Object.entries(t.shadow[mode])) v.push(`--sh-${k}:${val.replace(/#[0-9A-Fa-f]{6,8}/g, cssColor)}`);
  return v.join(';');
}
/** px → rem（1rem = 16px 时数值不变）。网页 CSS 的字号 / 行高 / 课表格子用 rem，跟根字号（应用内字号档位 × 宿主系统倍率）缩放（UI4-P2-5）。 */
export const rem = n => (+(n / 16).toFixed(4) + 'rem').replace(/^0\./, '.');
/** 跟文字一起缩放的布局令牌（课表格子：节次列宽、行高、表头高）。其余布局令牌（侧栏、窗口最小尺寸、触控目标）保持 px。 */
const TEXT_LAYOUT = new Set(['gridPeriodCol', 'gridRow', 'gridRowCompact', 'gridHeader']);
function typeVars(scale, unit = px) {
  const v = [];
  for (const [k, [size, lh, w, fam]] of Object.entries(scale)) {
    const n = kebab(k);
    v.push(`--fs-${n}:${unit(size)}`, `--lh-${n}:${unit(lh)}`, `--fw-${n}:${w}`, `--ff-${n}:var(--font-${fam})`);
  }
  return v.join(';');
}

export function genCss(t) {
  const statics = [
    `--font-sans:${fontStack(t.font.sans)}`, `--font-serif:${fontStack(t.font.serif)}`, `--font-mono:${fontStack(t.font.mono)}`,
    typeVars(t.type.mobile, rem),
    ...Object.entries(t.space).map(([k, n]) => `--sp-${k.replace('_', '-')}:${px(n)}`),
    ...Object.entries(t.radius).map(([k, n]) => `--r-${kebab(k)}:${px(n)}`),
    ...Object.entries(t.border).map(([k, n]) => `--bw-${kebab(k)}:${px(n)}`),
    ...Object.entries(t.motion.duration).map(([k, n]) => `--dur-${kebab(k)}:${n}ms`),
    '--dur-fade:120ms',
    ...Object.entries(t.motion.easing).map(([k, s]) => `--ease-${kebab(k)}:${s}`),
    ...Object.entries(t.layout).map(([k, n]) => `--l-${kebab(k)}:${TEXT_LAYOUT.has(k) ? rem(n) : px(n)}`),
    ...Object.entries(t.z).map(([k, n]) => `--z-${kebab(k)}:${n}`),
    `--icon:${t.icon.size}px`, `--icon-sm:${t.icon.sizeSm}px`, `--icon-lg:${t.icon.sizeLg}px`, `--icon-stroke:${t.icon.stroke}`,
  ].join(';');
  const reduce = Object.keys(t.motion.duration).map(k => `--dur-${kebab(k)}:1ms`).join(';');
  return `/* ${HEAD} */
:root{color-scheme:light;${cssVars(t, 'light')};${statics}}
:root[data-theme=dark]{color-scheme:dark;${cssVars(t, 'dark')}}
@media (prefers-color-scheme:dark){:root:not([data-theme]){color-scheme:dark;${cssVars(t, 'dark')}}}
:root[data-form=desktop]{${typeVars(t.type.desktop, rem)}}
:root[data-reduce-motion]{${reduce}}
@media (prefers-reduced-motion:reduce){:root{${reduce}}}
`;
}

export function genWxss(t) {
  const vars = mode => {
    const v = [];
    for (const [k, val] of Object.entries(t.color[mode])) v.push(`--${kebab(k)}:${cssColor(val)}`);
    t.course[mode].forEach((c, i) => v.push(`--c${i}:${c.bg}`, `--c${i}-ink:${c.ink}`, `--c${i}-bar:${c.bar}`));
    return v.join(';');
  };
  const statics = [
    `--font-sans:${fontStack(t.font.sans)}`, `--font-serif:${fontStack(t.font.serif)}`,
    typeVars(t.type.mobile),
    ...Object.entries(t.space).map(([k, n]) => `--sp-${k.replace('_', '-')}:${px(n)}`),
    ...Object.entries(t.radius).map(([k, n]) => `--r-${kebab(k)}:${px(n)}`),
  ].join(';');
  return `/* ${HEAD} 小程序需在 app.json 开启 "darkmode": true。 */
page{${vars('light')};${statics}}
@media (prefers-color-scheme:dark){page{${vars('dark')}}}
`;
}

export function genSwift(t) {
  const rgba = h => { const c = parseHex(h); return c.a === 255 ? `SJRGBA(0x${hex6(c.rgb)})` : `SJRGBA(0x${hex6(c.rgb)}, alpha: ${+(c.a / 255).toFixed(3)})`; };
  const dyn = (l, d) => `SJDynamic(light: ${rgba(l)}, dark: ${rgba(d)})`;
  const colors = Object.keys(t.color.light).map(k => `    public static let ${k} = ${dyn(t.color.light[k], t.color.dark[k])}`).join('\n');
  const course = t.course.light.map((c, i) => {
    const d = t.course.dark[i];
    return `        SJCourseColor(bg: ${dyn(c.bg, d.bg)}, ink: ${dyn(c.ink, d.ink)}, bar: ${dyn(c.bar, d.bar)})`;
  }).join(',\n');
  const type = (scale) => Object.entries(scale).map(([k, [s, lh, w, fam]]) => `        public static let ${k} = SJTypeStyle(size: ${s}, lineHeight: ${lh}, weight: ${w}, serif: ${fam === 'serif'})`).join('\n');
  const nums = (name, obj, f = k => k) => `public enum ${name} {\n${Object.entries(obj).filter(([k]) => !k.startsWith('$')).map(([k, n]) => `    public static let ${f(k)}: Double = ${n}`).join('\n')}\n}`;
  return `// ${HEAD}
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
${colors}
    /// 课程色板（键 c0…c11 与 WidgetSnapshot.sessions[].color 对应）。
    public static let course: [SJCourseColor] = [
${course}
    ]
    /// "c3" → 第 3 号课程色；未知键回落到 c0。
    public static func course(_ key: String) -> SJCourseColor {
        if key.hasPrefix("c"), let i = Int(key.dropFirst()), course.indices.contains(i) { return course[i] }
        return course[0]
    }
}

public enum SJType {
    public enum Mobile {
${type(t.type.mobile)}
    }
    public enum Desktop {
${type(t.type.desktop)}
    }
}

${nums('SJSpace', t.space, k => 's' + k)}

${nums('SJRadius', t.radius)}

${nums('SJLayout', t.layout)}

public enum SJMotion {
${Object.entries(t.motion.duration).map(([k, n]) => `    public static let ${k}: Double = ${n / 1000}`).join('\n')}
}

/// 弹簧预设（response 秒 / dampingFraction），与 Web UI 同一组数：\`.spring(response:dampingFraction:)\`。
public enum SJSpring {
${Object.entries(springs(t)).flatMap(([p, set]) => Object.entries(set).map(([k, s]) => `    public static let ${p}${k[0].toUpperCase() + k.slice(1)}: (response: Double, dampingFraction: Double) = (${s.response}, ${s.damping})`)).join('\n')}
}

/// 手势与转场的几何参数（比例或 pt），与 Web UI 同一组数。
public enum SJGesture {
${Object.entries(gestures(t)).map(([k, n]) => `    public static let ${k}: Double = ${n}`).join('\n')}
}
`;
}

export function genAndroid(t) {
  const head = `<?xml version="1.0" encoding="utf-8"?>\n<!-- ${HEAD} -->\n<resources>\n`;
  const colors = mode => head + Object.entries(t.color[mode]).map(([k, v]) => `    <color name="sj_${snake(k)}">${androidColor(v)}</color>`).join('\n') + '\n'
    + t.course[mode].map((c, i) => [`    <color name="sj_c${i}">${androidColor(c.bg)}</color>`, `    <color name="sj_c${i}_ink">${androidColor(c.ink)}</color>`, `    <color name="sj_c${i}_bar">${androidColor(c.bar)}</color>`].join('\n')).join('\n') + '\n</resources>\n';
  const dimens = head
    + Object.entries(t.space).map(([k, n]) => `    <dimen name="sj_space_${k}">${n}dp</dimen>`).join('\n') + '\n'
    + Object.entries(t.radius).map(([k, n]) => `    <dimen name="sj_radius_${snake(k)}">${n}dp</dimen>`).join('\n') + '\n'
    + Object.entries(t.type.mobile).map(([k, [s]]) => `    <dimen name="sj_text_${snake(k)}">${s}sp</dimen>`).join('\n') + '\n'
    + Object.entries(t.motion.duration).map(([k, n]) => `    <integer name="sj_duration_${snake(k)}">${n}</integer>`).join('\n') + '\n'
    // Compose spring(dampingRatio, stiffness)：stiffness = (2π / response)²（质量 1）
    + Object.entries(springs(t)).flatMap(([p, set]) => Object.entries(set).map(([k, s]) => `    <item name="sj_spring_${p}_${snake(k)}_damping" format="float" type="dimen">${s.damping}</item>\n    <item name="sj_spring_${p}_${snake(k)}_stiffness" format="float" type="dimen">${stiffness(s)}</item>`)).join('\n') + '\n'
    + Object.entries(gestures(t)).map(([k, n]) => `    <item name="sj_gesture_${snake(k)}" format="float" type="dimen">${n}</item>`).join('\n') + '\n</resources>\n';
  return { 'android/values/sj_colors.xml': colors('light'), 'android/values-night/sj_colors.xml': colors('dark'), 'android/values/sj_dimens.xml': dimens };
}

export function genC(t) {
  const lines = [];
  for (const mode of ['light', 'dark']) {
    for (const [k, v] of Object.entries({ ...t.color[mode], ...courseFlat(t.course[mode]) })) {
      const c = parseHex(v), name = `SJ_${mode.toUpperCase()}_${snake(k).toUpperCase()}`;
      lines.push(`#define ${name} 0x${hex6(c.rgb)}u`);
      if (c.a !== 255) lines.push(`#define ${name}_ALPHA ${c.a}u`);
    }
  }
  return `/* ${HEAD} */
/* 原生窗口背景、标题栏、托盘菜单等用的颜色与尺寸常量。颜色为 0xRRGGBB。 */
#ifndef SJ_THEME_H
#define SJ_THEME_H

${lines.join('\n')}

#define SJ_RGB_R(c) (((c) >> 16) & 0xFFu)
#define SJ_RGB_G(c) (((c) >> 8) & 0xFFu)
#define SJ_RGB_B(c) ((c) & 0xFFu)
/* Win32 COLORREF（0x00BBGGRR） */
#define SJ_COLORREF(c) ((SJ_RGB_B(c) << 16) | (SJ_RGB_G(c) << 8) | SJ_RGB_R(c))
/* GdkRGBA 等浮点分量 */
#define SJ_RGB_RF(c) (SJ_RGB_R(c) / 255.0)
#define SJ_RGB_GF(c) (SJ_RGB_G(c) / 255.0)
#define SJ_RGB_BF(c) (SJ_RGB_B(c) / 255.0)

${Object.entries(t.layout).map(([k, n]) => `#define SJ_LAYOUT_${snake(k).toUpperCase()} ${n}`).join('\n')}

#endif /* SJ_THEME_H */
`;
}

/** WidgetSnapshot.theme：只含不透明颜色，平铺键。 */
export function widgetTheme(t) {
  const pick = mode => {
    const out = {};
    for (const [k, v] of Object.entries({ ...t.color[mode], ...courseFlat(t.course[mode]) })) if (parseHex(v).a === 255) out[k] = v.toUpperCase();
    return out;
  };
  return { light: pick('light'), dark: pick('dark') };
}

export function genIcons(dir) {
  const names = readdirSync(dir).filter(f => f.endsWith('.svg')).sort();
  const symbols = names.map(f => {
    const src = readFileSync(join(dir, f), 'utf8');
    const m = /^<svg [^>]*viewBox="0 0 24 24"[^>]*>([\s\S]*)<\/svg>\s*$/.exec(src);
    if (!m) throw new Error('图标必须是 24×24 viewBox 的单个 <svg>：' + f);
    if (/<(script|foreignObject|image|style)|on[a-z]+=|href=/i.test(m[1])) throw new Error('图标含不允许的元素/属性：' + f);
    return { name: f.slice(0, -4), body: m[1].replace(/\s+/g, ' ').replace(/> </g, '><').trim() };
  });
  const sprite = '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="0" height="0" class="sj-sprite">'
    + symbols.map(s => `<symbol id="i-${s.name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${s.body}</symbol>`).join('') + '</svg>';
  const compact = '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="0" height="0" class="sj-sprite">'
    + symbols.map(s => `<symbol id="i-${s.name}" viewBox="0 0 24 24">${s.body}</symbol>`).join('') + '</svg>';
  return { names: symbols.map(s => s.name), sprite, compact };
}

export function genTs(t, icons, mark) {
  const theme = widgetTheme(t);
  return `// ${HEAD}
/* eslint-disable */
export const color = ${JSON.stringify(t.color)} as const;
export const course = ${JSON.stringify(t.course.light.map((c, i) => ({ hue: c.hue, light: { bg: c.bg, ink: c.ink, bar: c.bar }, dark: { bg: t.course.dark[i].bg, ink: t.course.dark[i].ink, bar: t.course.dark[i].bar } })))} as const;
export const COURSE_KEYS = ${JSON.stringify(t.course.light.map((_, i) => 'c' + i))} as const;
/** 只要色相 / 页面底色时用这两个小表，免得把整张 course / color 表打进首屏（UI4-P2-4）。 */
export const COURSE_HUES = ${JSON.stringify(t.course.light.map(c => c.hue))} as const;
export const background = ${JSON.stringify({ light: t.color.light.bg, dark: t.color.dark.bg })} as const;
export type CourseKey = (typeof COURSE_KEYS)[number];
export const layout = ${JSON.stringify(t.layout)} as const;
export const motion = ${JSON.stringify(t.motion.duration)} as const;
export const spring = ${JSON.stringify(springs(t))} as const;
export const gesture = ${JSON.stringify(gestures(t))} as const;
export const widgetTheme: { light: Record<string, string>; dark: Record<string, string> } = ${JSON.stringify(theme)};
export const widgetStrings: Record<string, string> = ${JSON.stringify(t.widget.strings)};
export const ICON_NAMES = ${JSON.stringify(icons.names)} as const;
export type IconName = (typeof ICON_NAMES)[number];
/** UI 用的紧凑 sprite：描边属性由 CSS（.icon）提供。 */
export const ICON_SPRITE = ${JSON.stringify(icons.compact)};
export const BRAND_MARK_PATH = ${JSON.stringify(/ d="([^"]+)"/.exec(mark)[1])};
`;
}

export function generate() {
  const t = JSON.parse(readFileSync(join(ROOT, 'tokens.json'), 'utf8'));
  const icons = genIcons(join(ROOT, 'icons'));
  const markSrc = join(ROOT, '..', '..', 'assets', 'brand', 'superjlu-mark.svg');
  const mark = compactMark(readFileSync(markSrc, 'utf8')).svg;
  return {
    'tokens.css': genCss(t),
    'tokens.wxss': genWxss(t),
    'tokens.ts': genTs(t, icons, mark),
    'widget-theme.json': JSON.stringify(widgetTheme(t), null, 2) + '\n',
    'widget-strings.json': JSON.stringify(t.widget.strings, null, 2) + '\n',
    'apple/SJTheme.swift': genSwift(t),
    ...genAndroid(t),
    'c/sj_theme.h': genC(t),
    'icons.svg': icons.sprite + '\n',
    'brand-mark.svg': mark,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes('--check');
  const out = generate(), dir = join(ROOT, 'generated'), stale = [];
  for (const [name, body] of Object.entries(out)) {
    const file = join(dir, name);
    const cur = existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (cur === body) continue;
    if (check) { stale.push(name); continue; }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
    console.log('写入', relative(ROOT, file), Buffer.byteLength(body), 'B');
  }
  if (check && stale.length) { console.error('generated/ 已过期，请运行 npm run gen：' + stale.join(', ')); process.exit(1); }
  if (check) console.log('generated/ 与 tokens.json 一致（' + Object.keys(out).length + ' 个文件）');
}
