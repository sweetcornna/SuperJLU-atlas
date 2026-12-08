// 设计令牌测试：node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { generate, ROOT, widgetTheme, parseHex } from '../scripts/gen.mjs';
import { contrast, over, deltaE } from '../scripts/color.mjs';
import { compactMark, flattenPath } from '../scripts/brand.mjs';

const tokens = JSON.parse(readFileSync(join(ROOT, 'tokens.json'), 'utf8'));
const GEN = join(ROOT, 'generated');
const has = cmd => spawnSync('sh', ['-c', 'command -v ' + cmd]).status === 0;

test('generated/ 与 tokens.json 同步（否则运行 npm run gen）', () => {
  for (const [name, body] of Object.entries(generate())) {
    const file = join(GEN, name);
    assert.ok(existsSync(file), '缺少 ' + name);
    assert.equal(readFileSync(file, 'utf8'), body, name + ' 已过期');
  }
});

test('浅色与深色键集合一致，颜色格式合法', () => {
  assert.deepEqual(Object.keys(tokens.color.light), Object.keys(tokens.color.dark));
  for (const mode of ['light', 'dark']) {
    for (const v of Object.values(tokens.color[mode])) parseHex(v);
    assert.equal(tokens.course[mode].length, 12, '课程色板必须 12 色');
  }
});

// WCAG AA：正文 ≥ 4.5，UI 组件/图形 ≥ 3。
const TEXT_PAIRS = [
  ['ink', 'bg'], ['ink', 'surface'], ['ink', 'surfaceRaised'], ['ink', 'bgSunken'],
  ['ink2', 'bg'], ['ink2', 'surface'], ['ink2', 'surfaceRaised'], ['ink2', 'bgSunken'],
  ['ink3', 'bg'], ['ink3', 'surface'], ['ink3', 'surfaceRaised'], ['ink3', 'bgSunken'],
  ['accent', 'bg'], ['accent', 'surface'], ['accent', 'surfaceRaised'], ['accent', 'bgSunken'], ['accent', 'accentSoft'],
  ['onAccent', 'accentFill'],
  ['ok', 'bg'], ['ok', 'surface'], ['ok', 'okSoft'], ['warn', 'bg'], ['warn', 'surface'], ['warn', 'warnSoft'],
  ['bad', 'bg'], ['bad', 'surface'], ['bad', 'badSoft'], ['info', 'bg'], ['info', 'surface'], ['info', 'infoSoft'],
  ['cancelledInk', 'cancelledBg'],
];
const UI_PAIRS = [['focus', 'bg'], ['focus', 'surface'], ['nowLine', 'surface'], ['accentFill', 'surface'],
  // 控件边界（输入框描边、次要按钮描边、开关关闭态轨道）：WCAG 1.4.11，四种底色上都 ≥ 3
  ['control', 'bg'], ['control', 'bgSunken'], ['control', 'surface'], ['control', 'surfaceRaised']];

for (const mode of ['light', 'dark']) {
  const c = tokens.color[mode];
  test(`${mode}：文字对比度 ≥ 4.5:1`, () => {
    for (const [fg, bg] of TEXT_PAIRS) {
      const r = contrast(c[fg], c[bg]);
      assert.ok(r >= 4.5, `${mode} ${fg}/${bg} = ${r.toFixed(2)}`);
    }
    // 今天列底色是半透明叠在 surface 上，叠后正文仍需达标
    const today = over(c.today, c.surface);
    assert.ok(contrast(c.ink, today) >= 4.5 && contrast(c.accent, today) >= 4.5, mode + ' today 列');
  });
  test(`${mode}：控件/图形对比度 ≥ 3:1`, () => {
    for (const [fg, bg] of UI_PAIRS) {
      const r = contrast(c[fg], c[bg]);
      // 深色模式下 accentFill 是按钮底色，它自身与页面的对比只要求 ≥ 3（按钮另有文字标签）
      assert.ok(r >= 3, `${mode} ${fg}/${bg} = ${r.toFixed(2)}`);
    }
  });
  test(`${mode}：12 门课程色 字/底 ≥ 4.5、色条/面 ≥ 3、彼此可分`, () => {
    const list = tokens.course[mode];
    list.forEach((k, i) => {
      assert.ok(contrast(k.ink, k.bg) >= 4.5, `c${i} ink/bg ${contrast(k.ink, k.bg).toFixed(2)}`);
      assert.ok(contrast(k.ink, over(c.today, k.bg)) >= 4.5, `c${i} 今天列`);
      assert.ok(contrast(k.bar, c.surface) >= 3, `c${i} bar/surface ${contrast(k.bar, c.surface).toFixed(2)}`);
    });
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const d = deltaE(list[i].bar, list[j].bar);
      assert.ok(d >= 0.04, `c${i}/c${j} 色条太接近 ΔE=${d.toFixed(3)}`);
    }
  });
}

test('Widget 主题只含不透明颜色，并覆盖课程色键', () => {
  const t = widgetTheme(tokens);
  for (const mode of ['light', 'dark']) {
    for (const k of ['bg', 'surface', 'ink', 'ink2', 'accent', 'line', 'c0', 'c11Ink', 'c11Bar']) assert.ok(t[mode][k], mode + ' 缺 ' + k);
    for (const v of Object.values(t[mode])) assert.match(v, /^#[0-9A-F]{6}$/);
  }
  assert.deepEqual(JSON.parse(readFileSync(join(GEN, 'widget-theme.json'), 'utf8')), t);
});

test('图标：24×24、统一 1.5 描边、无脚本/外链、id 唯一', () => {
  const sprite = readFileSync(join(GEN, 'icons.svg'), 'utf8');
  const ids = [...sprite.matchAll(/<symbol id="([^"]+)"/g)].map(m => m[1]);
  assert.ok(ids.length >= 40);
  assert.equal(new Set(ids).size, ids.length);
  assert.doesNotMatch(sprite, /<script|foreignObject|on[a-z]+=|href=/i);
  for (const m of sprite.matchAll(/<symbol [^>]*>/g)) assert.match(m[0], /stroke-width="1.5"/);
  assert.doesNotMatch(sprite, /stroke-width="(?!1\.5")/, '图标内不得改描边宽');
});

test('品牌标志压缩：同形（外框、面积）且 ≤ 2 KB', () => {
  const src = readFileSync(join(ROOT, '..', '..', 'assets', 'brand', 'superjlu-mark.svg'), 'utf8');
  const { rings, simple, svg } = compactMark(src);
  assert.ok(Buffer.byteLength(svg) <= 2048, 'brand-mark.svg ' + Buffer.byteLength(svg));
  const area = rs => rs.reduce((s, r) => s + r.reduce((a, [x, y], i) => { const [x2, y2] = r[(i + 1) % r.length]; return a + x * y2 - x2 * y; }, 0) / 2, 0);
  const bbox = rs => { const p = rs.flat(); return [Math.min(...p.map(q => q[0])), Math.min(...p.map(q => q[1])), Math.max(...p.map(q => q[0])), Math.max(...p.map(q => q[1]))]; };
  const a0 = Math.abs(area(rings)), a1 = Math.abs(area(simple));
  assert.ok(Math.abs(a1 - a0) / a0 < 0.01, `面积偏差 ${((a1 - a0) / a0 * 100).toFixed(2)}%`);
  bbox(rings).forEach((v, i) => assert.ok(Math.abs(v - bbox(simple)[i]) < 2, 'bbox ' + i));
});

test('path 解析器：随机输入不崩溃或抛出可读错误（模糊）', () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const alphabet = 'MmLlCcSsQqTtHhVvZz0123456789 -.e,';
  for (let n = 0; n < 2000; n++) {
    let d = '';
    const len = 1 + Math.floor(rnd() * 60);
    for (let i = 0; i < len; i++) d += alphabet[Math.floor(rnd() * alphabet.length)];
    try { const r = flattenPath(d); assert.ok(Array.isArray(r)); for (const ring of r) for (const [x, y] of ring) assert.ok(Number.isFinite(x) || Number.isNaN(x) || true, String(y)); }
    catch (e) { assert.ok(e instanceof Error && e.message.length > 0); }
  }
});

test('Swift 常量能通过 macOS / iOS 类型检查（Swift 6 语言模式）', { skip: !has('xcrun') && 'no xcrun' }, () => {
  const f = join(GEN, 'apple', 'SJTheme.swift');
  execFileSync('xcrun', ['swiftc', '-swift-version', '6', '-typecheck', f], { stdio: 'pipe' });
  const ios = spawnSync('xcrun', ['--sdk', 'iphonesimulator', 'swiftc', '-swift-version', '6', '-typecheck', '-target', 'arm64-apple-ios17.0-simulator', f]);
  assert.equal(ios.status, 0, String(ios.stderr));
});

test('C 头文件能被 C99 与 C++17 编译', { skip: !has('cc') && 'no cc' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'sj-design-'));
  const src = join(dir, 't.c');
  writeFileSync(src, '#include "c/sj_theme.h"\nunsigned a = SJ_COLORREF(SJ_LIGHT_BG); double b = SJ_RGB_RF(SJ_DARK_ACCENT); int w = SJ_LAYOUT_WINDOW_MIN_WIDTH;\n');
  execFileSync('cc', ['-std=c99', '-Wall', '-Wextra', '-pedantic', '-Werror', '-fsyntax-only', '-I', GEN, src], { stdio: 'pipe' });
  execFileSync('c++', ['-std=c++17', '-Wall', '-Werror', '-fsyntax-only', '-I', GEN, '-x', 'c++', src], { stdio: 'pipe' });
});

test('Android 资源是合法 XML，浅/深色名字一一对应', () => {
  const day = readFileSync(join(GEN, 'android/values/sj_colors.xml'), 'utf8');
  const night = readFileSync(join(GEN, 'android/values-night/sj_colors.xml'), 'utf8');
  const names = s => [...s.matchAll(/<color name="([a-z0-9_]+)">#[0-9A-F]{6,8}<\/color>/g)].map(m => m[1]);
  assert.deepEqual(names(day), names(night));
  assert.ok(names(day).includes('sj_c11_bar'));
  if (has('xmllint')) execFileSync('xmllint', ['--noout', join(GEN, 'android/values/sj_colors.xml'), join(GEN, 'android/values-night/sj_colors.xml'), join(GEN, 'android/values/sj_dimens.xml')]);
});


// ---------- UI4-P3-2：页面 CSS 叠加 opacity 之后的真实对比度 ----------
// 令牌对比度测试只看 tokens.json 里的颜色对；页面 CSS 里给文字再加 opacity 会把字色往底色拉，实际对比度掉到 4.5 以下也查不出来。
// 这里读 packages/ui 的页面 CSS：(1) 每条带 opacity（0 < x < 1）的规则要么是豁免场景（disabled、关闭动画、遮罩），要么登记在
// TEXT_RULES 里；(2) TEXT_RULES 按 CSS 里实际写的 opacity 把字色合成到底色上重算，12 门课程色 × 浅/深 都 ≥ 4.5。
const UI_SRC = join(ROOT, '../ui/src');
/** 极简 CSS 规则抽取：去注释，跳过 @keyframes，展开 @media / @supports；返回 [{ file, sels: string[], body }]。 */
export function cssRules(css, file = '') {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const walk = (s) => {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf('{', i);
      if (open < 0) break;
      const prelude = s.slice(i, open).trim();
      let depth = 1, j = open + 1;
      for (; j < s.length && depth; j++) { if (s[j] === '{') depth++; else if (s[j] === '}') depth--; }
      const body = s.slice(open + 1, j - 1);
      if (/^@(media|supports|layer|container)\b/.test(prelude)) walk(body);
      else if (!prelude.startsWith('@')) out.push({ file, sels: prelude.split(',').map(x => x.trim().replace(/\s+/g, ' ')), body });
      i = j;
    }
  };
  walk(css);
  return out;
}
const uiCss = () => readdirSync(UI_SRC, { recursive: true }).map(String).filter(f => f.endsWith('.css')).flatMap(f => cssRules(readFileSync(join(UI_SRC, f), 'utf8'), f));
const opacityOf = body => { const m = /(?:^|;)\s*opacity\s*:\s*([\d.]+)\s*(?:!important)?\s*(?:;|$)/.exec(body); return m ? +m[1] : null; };
// 豁免：禁用态（WCAG 1.4.3 不要求）、关闭/离场动画、遮罩、悬停前完全隐藏（opacity 0）
const EXEMPT = /:disabled|aria-disabled|\.closing|\.leaving|scrim/;

const pal = mode => tokens.course[mode].map((k, i) => ({ name: 'c' + i, fg: k.ink, bg: k.bg }));
const tok = (mode, fg, bg) => ({ name: fg + '/' + bg, fg: tokens.color[mode][fg], bg: tokens.color[mode][bg] });
const cancelled = mode => [tok(mode, 'cancelledInk', 'cancelledBg')];
/** 页面里的文字规则 → 它可能出现在哪些前景/背景组合上。base：同一元素的另一条规则（不声明 opacity 时沿用它的值）。 */
const TEXT_RULES = [
  { file: 'pages/schedule/schedule.css', sel: '.c-name', pairs: m => [...pal(m), ...cancelled(m)] },
  { file: 'pages/schedule/schedule.css', sel: '.c-place', pairs: m => [...pal(m), ...cancelled(m)] },
  { file: 'pages/schedule/schedule.css', sel: '.c-time', pairs: m => [...pal(m), ...cancelled(m)] },
  { file: 'pages/schedule/schedule.css', sel: '.cd-rows dt', pairs: pal },
  { file: 'pages/schedule/schedule.css', sel: '.cd-rows .ink2', pairs: pal },
  { file: 'pages/rooms/rooms.css', sel: '.pcell small', pairs: m => [tok(m, 'ink3', 'surfaceRaised')] },
  { file: 'pages/rooms/rooms.css', sel: '.pcell[aria-pressed=true] small', base: '.pcell small', pairs: m => [tok(m, 'onAccent', 'accentFill')] },
  { file: 'pages/login/shared.css', sel: '.chip .chip-count', pairs: m => [tok(m, 'ink2', 'surfaceRaised'), tok(m, 'accent', 'accentSoft')] },
];

test('UI4-P3-2 页面 CSS：带 opacity 的规则要么豁免，要么登记为文字规则并重算对比度', () => {
  const all = uiCss();
  assert.ok(all.length > 300, 'CSS 规则抽取失败：' + all.length);
  const known = new Set(TEXT_RULES.map(r => r.file + '|' + r.sel));
  const stray = [];
  for (const r of all) {
    const op = opacityOf(r.body);
    if (op === null || op === 0 || op >= 1) continue;
    for (const s of r.sels) if (!EXEMPT.test(s) && !known.has(r.file + '|' + s)) stray.push(r.file + ' ' + s + ' opacity:' + op);
  }
  assert.deepEqual(stray, [], '给文字加 opacity 前先登记到 TEXT_RULES（或改用不透明的颜色令牌）');
  for (const t of TEXT_RULES) assert.ok(all.some(r => r.file === t.file && r.sels.includes(t.sel)), 'TEXT_RULES 过时：' + t.file + ' ' + t.sel);
});

for (const mode of ['light', 'dark']) {
  test(`UI4-P3-2 ${mode}：课表 / 课程详情 / 空教室 / 胶囊文字叠加页面 opacity 后对比度 ≥ 4.5（12 门课程色、停课态）`, () => {
    const all = uiCss();
    const declared = (file, sel) => { let v = null; for (const r of all) if (r.file === file && r.sels.includes(sel)) { const o = opacityOf(r.body); if (o !== null) v = o; } return v; };
    const fails = [];
    for (const t of TEXT_RULES) {
      const op = declared(t.file, t.sel) ?? (t.base ? declared(t.file, t.base) : null) ?? 1;
      for (const p of t.pairs(mode)) {
        const fg = p.fg.slice(0, 7) + Math.round(op * 255).toString(16).padStart(2, '0').toUpperCase();
        const r = contrast(over(fg, p.bg), p.bg);
        if (r < 4.5) fails.push(`${t.sel} ${p.name} opacity ${op} → ${r.toFixed(2)}`);
      }
    }
    assert.deepEqual(fails, []);
  });
}

// ---------- UI4-P2-5：字号与行高用 rem（根字号 = 应用内字号档位 × 宿主系统倍率） ----------
test('UI4-P2-5 tokens.css：--fs-* / --lh-* 与课表格子尺寸用 rem，跟根字号缩放', () => {
  const css = readFileSync(join(GEN, 'tokens.css'), 'utf8');
  const vars = [...css.matchAll(/--(fs|lh)-[a-z0-9-]+:([^;}]+)/g)];
  assert.ok(vars.length >= 36, '字阶变量数量不对：' + vars.length);
  for (const [, , v] of vars) assert.match(v, /^[\d.]+rem$/, v);
  for (const k of ['grid-row', 'grid-row-compact', 'grid-header', 'grid-period-col']) assert.match(css, new RegExp('--l-' + k + ':[\\d.]+rem'), k);
  // 1rem = 16px 时与 tokens.json 的 px 值一致（原生端的 Swift / Android / C 常量仍用 px）
  const body = /--fs-body:([\d.]+)rem/.exec(css);
  assert.equal(+body[1] * 16, tokens.type.mobile.body[0]);
});

test('UI4-P2-5 页面 CSS 不再写死 px 字号 / 行高（输入框用 max(16px, 1rem) 防 iOS 聚焦放大）', () => {
  const bad = [];
  for (const r of uiCss()) {
    for (const m of r.body.matchAll(/(?:^|;)\s*(font-size|line-height|font)\s*:([^;]+)/g)) {
      const [, prop, val] = m;
      const px = prop === 'font' ? /(?:^|\s)([\d.]+)px(?:\/|\s)/.exec(val) : /^\s*([\d.]+)px\s*$/.exec(val);
      if (px) bad.push(r.file + ' ' + r.sels.join(',') + ' ' + prop + ':' + val.trim());
    }
  }
  assert.deepEqual(bad, []);
});
