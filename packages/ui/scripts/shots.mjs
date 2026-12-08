#!/usr/bin/env node
// npm run shots：新 UI 与 v1 的对照截图。
//   新 UI → docs/rewrite/shots/fe1/<设备>-<主题>-<状态>.png
//     设备：iphone15(393×852, iOS) / pixel8(412×915, Android) / macos / windows / linux（1280×800）
//     状态：schedule（有课，第 8 周周二 10:20）/ empty / loading / nav（切到「更多」）/ sheet（课程详情）
//   v1   → docs/rewrite/shots/v1/<设备>-<主题>-<状态>.png（v1 是同一网页，桌面三平台只截一份 desktop）
// v1 启动方式见 scripts/v1-server.mjs（临时 HOME、不碰钥匙串、只连回环、uv --frozen --offline）。
// 浏览器时区固定 Asia/Shanghai：v1 用设备本地时间算“今天/正在上”（在美西时区的机器上会显示成周一晚上），新 UI 固定按上海时间。
// 参数：--only=fe1|v1  --v1-home=<临时目录>（缺省系统临时目录）
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from './serve.mjs';
import { startV1, guardCheck, realConfigExists, REPO } from './v1-server.mjs';
import { UI } from './build.mjs';

const arg = n => process.argv.find(a => a.startsWith('--' + n + '='))?.split('=')[1];
const only = arg('only');
const OUT = join(REPO, 'docs/rewrite/shots');
const NOW = '2026-10-27T10:20:00+08:00';
const DEVICES = [
  { id: 'iphone15', platform: 'ios', viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
  { id: 'pixel8', platform: 'android', viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
  { id: 'macos', platform: 'macos', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  { id: 'windows', platform: 'windows', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  { id: 'linux', platform: 'linux', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
];
const STATES = ['schedule', 'empty', 'loading', 'nav', 'sheet'];
const THEMES = ['light', 'dark'];
const settle = page => page.evaluate(() => document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))));

async function shootFe1(browser) {
  const dir = join(OUT, 'fe1');
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  const srv = await serve(join(UI, 'dist'));
  const problems = [];
  for (const d of DEVICES) for (const theme of THEMES) for (const state of STATES) {
    const { id, platform, ...ctxOpts } = d;
    const ctx = await browser.newContext({ ...ctxOpts, colorScheme: theme, reducedMotion: 'reduce', timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
    const page = await ctx.newPage();
    page.on('pageerror', e => problems.push(`${id}/${theme}/${state}: ${e.message}`));
    page.on('request', r => { if (!r.url().startsWith(srv.url) && !/^(data|blob|about):/.test(r.url())) problems.push('外部请求 ' + r.url()); });
    const seed = state === 'empty' ? 'empty' : state === 'loading' ? 'loading' : 'student';
    const q = new URLSearchParams({ platform, scheme: theme, seed, now: NOW, latency: state === 'loading' ? '600000' : '0' });
    await page.goto(srv.url + '?' + q);
    await page.waitForSelector('html[data-ready]');
    if (state === 'schedule' || state === 'sheet') await page.waitForSelector('.course');
    if (state === 'nav') { await page.locator('button[data-tab="more"]').first().click(); await page.waitForSelector('.account-card'); }
    if (state === 'sheet') { await page.locator('.course', { hasText: '计算机网络' }).last().click(); await page.waitForSelector('.course-detail'); }
    await settle(page);
    await page.screenshot({ path: join(dir, `${id}-${theme}-${state}.png`) });
    await ctx.close();
  }
  await srv.close();
  return problems;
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
    for (const d of devices) for (const theme of THEMES) for (const state of STATES) {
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
      await page.screenshot({ path: join(dir, `${id}-${theme}-${state}.png`) });
      await ctx.close();
    }
  } finally { await full.close(); await empty.close(); }
  const g = guardCheck(cfgBefore);
  if (!g.uvLockUnchanged) problems.push('uv.lock 被改动');
  if (g.realConfigExists !== g.realConfigExistedBefore) problems.push('真实 ~/.config/jlu-toolkit 被创建');
  return { problems, guard: g, home };
}

const browser = await chromium.launch();
const t0 = performance.now();
const report = {};
if (only !== 'v1') report.fe1 = await shootFe1(browser);
if (only !== 'fe1') report.v1 = await shootV1(browser);
await browser.close();
for (const k of ['fe1', 'v1']) {
  const dir = join(OUT, k);
  try {
    const files = readdirSync(dir).filter(f => f.endsWith('.png'));
    const bytes = files.reduce((s, f) => s + statSync(join(dir, f)).size, 0);
    console.log(`${k}: ${files.length} 张，${(bytes / 1024 / 1024).toFixed(2)} MB`);
  } catch { /* 未截 */ }
}
console.log(JSON.stringify(report, null, 1), `\n耗时 ${((performance.now() - t0) / 1000).toFixed(1)} s`);
if ((report.fe1 ?? []).length || (report.v1?.problems ?? []).length) process.exitCode = 1;
