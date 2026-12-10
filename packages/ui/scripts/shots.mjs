#!/usr/bin/env node
// npm run shots：最终截图与 v1 对照，全部有损压缩成 WebP（每张 ≤ 80 KB；docs/rewrite/shots 的图片合计必须 < 6 MB，录屏 recordings/ 另算，见 test/unit/shots.test.ts）。
//   最终 → docs/rewrite/shots/final/<设备>-<主题>-<状态>.webp（FE-R4：合并原 fe1 / fe-pages-a / fe-pages-b）
//     设备：iphone15(393×852 @2x, iOS) / pixel8(412×915 @2x, Android) / macos / windows（1280×800）
//     状态：schedule（有课，第 8 周周二 10:20）/ sheet（课程详情）/ grades / exams / academic（展开第一个课组）
//           rooms（查询结果）/ notices / more / login（未登录 › 更多 › 登录）
//     另有 iphone15-light-text200-<状态>：宿主系统字号 200%（AppInfo.textScale = 2，UI4-P2-5）；2026-12 重设计起覆盖全部 9 个状态
//   v1   → docs/rewrite/shots/v1/<设备>-<主题>-<状态>.webp（v1 是同一网页，桌面三平台只截一份 desktop）
// v1 启动方式见 scripts/v1-server.mjs（临时 HOME、不碰钥匙串、只连回环、uv --frozen --offline）。
// 浏览器时区固定 Asia/Shanghai：v1 用设备本地时间算“今天/正在上”（在美西时区的机器上会显示成周一晚上），新 UI 固定按上海时间。
// 压缩：手机按 @2x 渲染、缩到 1.5 倍宽（iPhone 590 px / Pixel 618 px）再编码；cwebp（libwebp）质量从 70 往下试到 ≤ 80 KB；
// 没有 cwebp 时用 ImageMagick（magick … .webp）；都没有就失败（不提交未压缩的截图）。
// 宿主 open.url 被替换成只记录：截图过程不会打开任何学校网站；所有请求只发往本地静态服务器。
// 参数：--only=final|v1  --v1-home=<临时目录>（缺省系统临时目录）  --recompress-v1（不重拍，只把 v1/ 里已有的 PNG 转成 WebP）
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from './serve.mjs';
import { startV1, guardCheck, realConfigExists, REPO } from './v1-server.mjs';
import { UI } from './build.mjs';

const arg = n => process.argv.find(a => a.startsWith('--' + n + '='))?.split('=')[1];
const flag = n => process.argv.includes('--' + n);
const only = arg('only');
const OUT = join(REPO, 'docs/rewrite/shots');
const NOW = '2026-10-27T10:20:00+08:00';
export const LIMIT = 80 * 1024, DIR_LIMIT = 6 * 1024 * 1024;
const DEVICES = [
  { id: 'iphone15', platform: 'ios', viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
  { id: 'pixel8', platform: 'android', viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
  { id: 'macos', platform: 'macos', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  { id: 'windows', platform: 'windows', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
];
const STATES = ['schedule', 'sheet', 'grades', 'exams', 'academic', 'rooms', 'notices', 'more', 'login'];
const TEXT200 = STATES;
const V1_STATES = ['schedule', 'empty', 'loading', 'nav', 'sheet'];
const THEMES = ['light', 'dark'];
const settle = page => page.evaluate(() => document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))));
const TMP = mkdtempSync(join(tmpdir(), 'sj-shots-'));

const has = cmd => spawnSync(cmd, ['-version']).status === 0;
const ENCODER = has('cwebp') ? 'cwebp' : has('magick') ? 'magick' : null;

/** PNG → WebP（width：缩放到的像素宽，0 = 原尺寸），质量 70 → 40 逐级降到 ≤ 80 KB；返回字节数。 */
export function toWebp(png, out, width = 0) {
  if (!ENCODER) throw new Error('没有 cwebp / magick，无法压缩截图（brew install webp）');
  let size = Infinity;
  for (const q of [70, 62, 54, 46, 40]) {
    const r = ENCODER === 'cwebp'
      ? spawnSync('cwebp', ['-quiet', '-q', String(q), '-m', '6', '-sharp_yuv', '-metadata', 'none', ...(width ? ['-resize', String(width), '0'] : []), png, '-o', out])
      : spawnSync('magick', [png, '-strip', ...(width ? ['-resize', String(width)] : []), '-quality', String(q), '-define', 'webp:method=6', out]);
    if (r.status !== 0) throw new Error('WebP 编码失败：' + (r.stderr?.toString() ?? ''));
    size = statSync(out).size;
    if (size <= LIMIT) break;
  }
  return size;
}

/** 手机（@2x）缩到 1.5 倍宽；桌面原尺寸。 */
const shotWidth = d => (d.deviceScaleFactor > 1.5 ? Math.round(d.viewport.width * 1.5) : 0);
async function save(page, out, d) {
  const png = join(TMP, 'shot.png');
  writeFileSync(png, await page.screenshot());
  return toWebp(png, out, shotWidth(d));
}

async function go(page, mobile, id) {
  // 手机底栏只有 课表 / 成绩 / 教室 / 通知 / 更多；考试、学业从「更多」进
  if (!mobile || !['exams', 'academic'].includes(id)) { await page.locator(`button[data-tab="${id}"]`).first().click(); return; }
  await page.locator('button[data-tab="more"]').first().click();
  await page.locator('.tabview[data-tab="more"] button', { hasText: id === 'exams' ? '考试' : '学业' }).first().click();
}

async function shootFinal(browser) {
  const dir = join(OUT, 'final');
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  const srv = await serve(join(UI, 'dist'));
  const problems = [], sizes = [];
  const jobs = [];
  for (const d of DEVICES) for (const theme of THEMES) for (const state of STATES) jobs.push({ d, theme, state, scale: 1 });
  for (const state of TEXT200) jobs.push({ d: DEVICES[0], theme: 'light', state, scale: 2 });
  for (const { d, theme, state, scale } of jobs) {
    const { id, platform, ...ctxOpts } = d;
    const mobile = !!ctxOpts.isMobile;
    const name = `${id}-${theme}-${scale === 2 ? 'text200-' : ''}${state}`;
    const ctx = await browser.newContext({ ...ctxOpts, colorScheme: theme, reducedMotion: 'reduce', timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
    const page = await ctx.newPage();
    page.on('pageerror', e => problems.push(`${name}: ${e.message}`));
    page.on('request', r => { if (!r.url().startsWith(srv.url) && !/^(data|blob|about):/.test(r.url())) problems.push(name + ' 外部请求 ' + r.url()); });
    const q = new URLSearchParams({ platform, scheme: theme, seed: state === 'login' ? 'empty' : 'student', now: NOW, latency: '0', ...(scale !== 1 ? { textScale: String(scale) } : {}) });
    await page.goto(srv.url + '?' + q);
    await page.waitForSelector('html[data-ready]');
    await page.evaluate(() => { const h = window.__mockHost; h.open.url = async u => { h.calls.push({ op: 'open.url', args: [u] }); }; });
    if (state === 'schedule' || state === 'sheet') await page.waitForSelector('.course');
    if (state === 'sheet') { await page.locator('.course', { hasText: '计算机网络' }).last().click(); await page.waitForSelector('.course-detail'); }
    if (state === 'grades') { await go(page, mobile, 'grades'); await page.waitForSelector('.gr-sum'); await page.waitForFunction(() => !document.querySelector('.gr-more')); }
    if (state === 'exams') { await go(page, mobile, 'exams'); await page.waitForSelector('.exam'); }
    if (state === 'academic') { await go(page, mobile, 'academic'); await page.waitForSelector('.ac-sum'); await page.locator('button.ac-group-head').first().click(); }
    if (state === 'rooms') {
      await go(page, mobile, 'rooms');
      await page.locator('.rooms-go').click();
      await page.locator('.rooms-sum h2', { hasText: '找到' }).waitFor();
    }
    if (state === 'notices') { await go(page, mobile, 'notices'); await page.waitForSelector('.notices .nrow'); }
    if (state === 'more') { await go(page, mobile, 'more'); await page.waitForSelector('.account-card'); }
    if (state === 'login') {
      await go(page, mobile, 'more');
      await page.locator('.account-card button', { hasText: '登录' }).click();
      await page.getByRole('textbox', { name: /账号/ }).fill('zhangsan2124');
    }
    await page.waitForTimeout(250);
    await settle(page);
    const size = await save(page, join(dir, name + '.webp'), d);
    sizes.push(size);
    if (size > LIMIT) problems.push(`${name}: ${(size / 1024).toFixed(0)} KB > 80 KB`);
    await ctx.close();
  }
  await srv.close();
  return { problems, count: sizes.length, max: Math.max(...sizes), bytes: sizes.reduce((s, x) => s + x, 0) };
}

async function shootV1(browser) {
  const dir = join(OUT, 'v1');
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  const home = arg('v1-home') || mkdtempSync(join(tmpdir(), 'sj-v1-'));
  const cfgBefore = realConfigExists();
  const full = await startV1({ home, name: 'demo', seed: true });
  const empty = await startV1({ home, name: 'empty', seed: false });
  const problems = [];
  const devices = [DEVICES[0], DEVICES[1], { ...DEVICES[2], id: 'desktop' }];
  try {
    for (const d of devices) for (const theme of THEMES) for (const state of V1_STATES) {
      const { id, platform, ...ctxOpts } = d;
      const ctx = await browser.newContext({ ...ctxOpts, colorScheme: theme, reducedMotion: 'reduce', timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
      const page = await ctx.newPage();
      page.on('request', r => { if (!/^http:\/\/127\.0\.0\.1:/.test(r.url()) && !/^(data|blob|about):/.test(r.url())) problems.push('v1 外部请求 ' + r.url()); });
      await page.clock.setFixedTime(new Date(NOW));
      if (state === 'loading') await page.route('**/api/**', () => {}); // 接口永不返回 = 加载中
      await page.goto((state === 'empty' ? empty : full).url, { waitUntil: state === 'loading' ? 'domcontentloaded' : 'load' });
      if (state === 'schedule' || state === 'sheet') await page.waitForSelector('#grid .cls');
      else if (state !== 'loading') await page.waitForTimeout(600);
      if (state === 'nav') { await page.locator('nav button[data-t="sz"]').click(); await page.waitForTimeout(300); }
      if (state === 'sheet') { await page.locator('#grid .cls', { hasText: '计算机网络' }).last().click(); await page.waitForSelector('#kb-dlg[open]'); }
      if (state === 'loading') await page.waitForTimeout(400);
      await settle(page);
      const size = await save(page, join(dir, `${id}-${theme}-${state}.webp`), d);
      if (size > LIMIT) problems.push(`v1 ${id}-${theme}-${state}: ${(size / 1024).toFixed(0)} KB > 80 KB`);
      await ctx.close();
    }
  } finally { await full.close(); await empty.close(); }
  const g = guardCheck(cfgBefore);
  if (!g.uvLockUnchanged) problems.push('uv.lock 被改动');
  if (g.realConfigExists !== g.realConfigExistedBefore) problems.push('真实 ~/.config/jlu-toolkit 被创建');
  return { problems, guard: g, home };
}

/** 只转码：v1/ 里已有的 PNG（手机 @2x）→ 同名 .webp（手机同样缩到 1.5 倍宽），删掉 PNG。 */
function recompressV1() {
  const dir = join(OUT, 'v1'), problems = [];
  for (const f of readdirSync(dir).filter(f => f.endsWith('.png'))) {
    const d = DEVICES.find(x => f.startsWith(x.id + '-')) ?? DEVICES[2];
    const size = toWebp(join(dir, f), join(dir, f.replace(/\.png$/, '.webp')), shotWidth(d));
    if (size > LIMIT) problems.push(`v1 ${f}: ${(size / 1024).toFixed(0)} KB > 80 KB`);
    else rmSync(join(dir, f));
  }
  return { problems };
}

const dirBytes = d => readdirSync(d, { withFileTypes: true }).reduce((s, e) => s + (e.isDirectory() ? dirBytes(join(d, e.name)) : statSync(join(d, e.name)).size), 0);

const t0 = performance.now();
const report = {};
if (flag('recompress-v1')) report.v1 = recompressV1();
else {
  // CI 的 runner 没装 Playwright 自带的 Chromium：SJ_CHROMIUM_CHANNEL=chrome 时改用系统 Chrome（与 test/e2e/helpers.mjs 一致）。
  const channel = process.env.SJ_CHROMIUM_CHANNEL;
  const browser = await chromium.launch(channel ? { channel } : {});
  try {
    if (only !== 'v1') report.final = await shootFinal(browser);
    if (only !== 'final') report.v1 = await shootV1(browser);
  } finally { await browser.close(); }
}
rmSync(TMP, { recursive: true, force: true });
for (const k of ['final', 'v1']) {
  try {
    const files = readdirSync(join(OUT, k));
    console.log(`${k}: ${files.length} 张，${(dirBytes(join(OUT, k)) / 1024 / 1024).toFixed(2)} MB`);
  } catch { /* 未截 */ }
}
const total = dirBytes(OUT) - (() => { try { return dirBytes(join(OUT, 'recordings')); } catch { return 0; } })();
console.log(`docs/rewrite/shots 图片合计 ${(total / 1024 / 1024).toFixed(2)} MB / 上限 6 MB（不含 recordings/）`);
console.log(JSON.stringify(report, null, 1), `\n耗时 ${((performance.now() - t0) / 1000).toFixed(1)} s`);
if (total >= DIR_LIMIT || Object.values(report).some(r => r.problems?.length)) process.exitCode = 1;
