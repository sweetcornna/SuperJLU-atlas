#!/usr/bin/env node
// 成绩 / 考试 / 学业三页截图（FE2）→ docs/rewrite/shots/fe-pages-a/<设备>-<主题>-<状态>.png，每张压到 ≤ 120 KB。
//   设备：iphone15(393×852 @2x, iOS) / pixel8(412×915 @2x, Android) / macos / windows（1280×800）——与 scripts/shots.mjs 相同
//   状态：grades（成绩汇总+列表）/ grades-rules（绩点规则面板：新版未启用说明、对比表）/ grades-edit（自定义方案勾选）
//         exams（倒计时与分组）/ academic（课组进度）/ academic-unknown（重算提交结果未知，先引导去教务核对）
// 先 node scripts/build.mjs（FakeApp）。压缩用 ImageMagick（magick，量化到调色板 PNG）；没有 magick 时保留原图并提示。
// 宿主 open.url 被替换成只记录：截图过程不会打开任何学校网站。
import { chromium } from 'playwright';
import { mkdirSync, rmSync, readdirSync, statSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { serve } from './serve.mjs';
import { UI } from './build.mjs';

const REPO = join(UI, '../..');
const OUT = join(REPO, 'docs/rewrite/shots/fe-pages-a');
const NOW = '2026-10-27T10:20:00+08:00';
const LIMIT = 120 * 1024;
const DEVICES = [
  { id: 'iphone15', platform: 'ios', viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
  { id: 'pixel8', platform: 'android', viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
  { id: 'macos', platform: 'macos', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  { id: 'windows', platform: 'windows', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
];
const STATES = ['grades', 'grades-rules', 'grades-edit', 'exams', 'academic', 'academic-unknown'];
const settle = page => page.evaluate(() => document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))));
const hasMagick = spawnSync('magick', ['-version']).status === 0;

/** 调色板量化：256 → 128 → 64 色，取第一个 ≤ 120 KB 的结果。 */
function compress(file) {
  if (!hasMagick) return statSync(file).size;
  for (const colors of [256, 128, 64]) {
    const tmp = file + '.q.png';
    const r = spawnSync('magick', [file, '-strip', '-dither', 'None', '-colors', String(colors), '-define', 'png:compression-level=9', 'PNG8:' + tmp]);
    if (r.status !== 0) break;
    if (statSync(tmp).size <= LIMIT || colors === 64) { renameSync(tmp, file); break; }
    rmSync(tmp);
  }
  return statSync(file).size;
}

async function go(page, mobile, id) {
  if (!mobile || id === 'grades') { await page.locator(`button[data-tab="${id}"]`).first().click(); return; }
  await page.locator('button[data-tab="more"]').first().click();
  await page.locator('.tabview[data-tab="more"] button', { hasText: id === 'exams' ? '考试' : '学业' }).first().click();
}

rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const srv = await serve(join(UI, 'dist'));
const browser = await chromium.launch();
const problems = [], sizes = [];
for (const d of DEVICES) for (const theme of ['light', 'dark']) for (const state of STATES) {
  const { id, platform, ...ctxOpts } = d;
  const mobile = !!ctxOpts.isMobile;
  const ctx = await browser.newContext({ ...ctxOpts, colorScheme: theme, reducedMotion: 'reduce', timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
  const page = await ctx.newPage();
  const tag = `${id}/${theme}/${state}`;
  page.on('pageerror', e => problems.push(tag + ': ' + e.message));
  page.on('request', r => { if (!r.url().startsWith(srv.url) && !/^(data|blob|about):/.test(r.url())) problems.push(tag + ' 外部请求 ' + r.url()); });
  if (state === 'academic-unknown') await page.addInitScript(() => { globalThis.__SJ_FAKE__ = { academic: 'unknown' }; });
  await page.goto(srv.url + '?' + new URLSearchParams({ platform, scheme: theme, seed: 'student', now: NOW, latency: '0' }));
  await page.waitForSelector('html[data-ready]');
  await page.evaluate(() => { const h = window.__mockHost; h.open.url = async u => { h.calls.push({ op: 'open.url', args: [u] }); }; });
  const pageId = state.split('-')[0];
  await go(page, mobile, pageId);
  if (pageId === 'grades') {
    await page.waitForSelector('.gr-sum');
    await page.waitForFunction(() => !document.querySelector('.gr-more'));
    if (state === 'grades-rules') { await page.locator('.gr-chip', { hasText: '规则' }).click(); await page.waitForSelector('.gr-rule-sheet'); await page.waitForTimeout(250); }
    if (state === 'grades-edit') {
      await page.locator('.gr-chip', { hasText: '方案' }).click();
      await page.getByRole('menuitem', { name: '新建自定义方案…' }).click();
      await page.waitForSelector('.gr-editbar');
      await page.locator('.gr-check').nth(1).uncheck();
    }
  }
  if (pageId === 'exams') await page.waitForSelector('.exam');
  if (pageId === 'academic') {
    await page.waitForSelector('.ac-sum');
    if (state === 'academic') { const h = page.locator('button.ac-group-head').first(); await h.click(); }
    if (state === 'academic-unknown') {
      await page.getByRole('button', { name: '请教务重新计算…' }).first().click();
      await page.locator('.dialog-actions button', { hasText: '确认重新计算' }).click();
      await page.locator('.ac-unknown').waitFor({ timeout: 20_000 });
      await page.locator('.ac-unknown').scrollIntoViewIfNeeded();
    }
  }
  await settle(page);
  const file = join(OUT, `${id}-${theme}-${state}.png`);
  await page.screenshot({ path: file });
  const size = compress(file);
  sizes.push(size);
  if (size > LIMIT) problems.push(`${tag}: ${(size / 1024).toFixed(0)} KB > 120 KB`);
  await ctx.close();
}
await browser.close(); await srv.close();
const files = readdirSync(OUT).filter(f => f.endsWith('.png'));
console.log(`${files.length} 张，最大 ${(Math.max(...sizes) / 1024).toFixed(0)} KB，合计 ${(sizes.reduce((s, x) => s + x, 0) / 1024 / 1024).toFixed(2)} MB${hasMagick ? '' : '（没有 magick，未压缩）'}`);
if (problems.length) { console.error(problems.join('\n')); process.exitCode = 1; }
