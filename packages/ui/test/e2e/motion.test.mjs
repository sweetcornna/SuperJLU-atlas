// 动效路径（2026-12 重设计，正常动效，不开减少动态效果）：弹簧过渡、打断、跟手。其余 e2e 默认减少动态效果，测不到这些。
//  · 出栈：出场页就是原来那个 DOM（滚动位置、页面状态都在），动画播完才移除；底下的根页面没有残留位移 / inert
//  · 连按方向键翻两周：先提交第一页再播第二页，落在第 10 周
//  · 翻周途中再按住拖动：从当前位置接住，松手按位置落到正确的一周，条带不残留位移、邻周卸载
//  · sheet 中档：向上拖内容区展开到全高；键盘 Tab 到下面看不到的行时自动展开
//  · iOS 左缘右滑返回：拖一点松手回弹（下层页重新隐藏），拖过一半松手出栈（根页面可交互）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, startServer, open, VIEW, touchPath, weekLabel } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

const tf = (page, sel) => page.evaluate(s => { const e = document.querySelector(s); return e ? (e.style.transform || 'none') : null; }, sel);
// 有限动画都播完（「正在上」的呼吸点是无限循环，不算）
const idle = page => page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity), null, { timeout: 4000 });
const steps = (x0, y0, x1, y1, n, wait = 0) => Array.from({ length: n }, (_, i) => [x0 + ((x1 - x0) * (i + 1)) / n, y0 + ((y1 - y0) * (i + 1)) / n, wait]);

test('出栈：出场页保留原 DOM 与滚动位置直到动画播完；根页面无残留位移、可交互', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', motion: true }, VIEW.iphone);
  await page.locator('button[data-tab="notices"]').first().click();
  await page.locator('.notices .nrow-btn').first().click();
  const sub = page.locator('.tabview[data-tab="notices"] .stack-page.pushed');
  await sub.waitFor();
  await idle(page);
  await sub.evaluate(e => { e.dataset.probe = '1'; e.scrollTop = 120; });
  const scrolled = await sub.evaluate(e => e.scrollTop);
  await page.locator('.tabview[data-tab="notices"] .back-btn').first().click();
  // 动画进行中：出场页还是同一个元素（没有重新挂载），滚动位置不变
  const mid = await page.evaluate(() => { const e = document.querySelector('.stack-page.pushed[data-probe="1"]'); return e ? { top: e.scrollTop, inert: e.inert } : null; });
  assert.ok(mid, '出场页在动画期间仍是原来的 DOM');
  assert.equal(mid.top, scrolled, '滚动位置保留');
  assert.equal(mid.inert, true, '出场页不可交互');
  await idle(page);
  assert.equal(await page.locator('.tabview[data-tab="notices"] .stack-page.pushed').count(), 0, '动画播完后移除');
  const root = page.locator('.tabview[data-tab="notices"] .stack-page[data-depth="0"]');
  assert.equal(await root.evaluate(e => [e.hidden, e.inert, e.style.transform || 'none', e.style.opacity || '1'].join('|')), 'false|false|none|1');
  await page.locator('.notices .nrow-btn').first().click();
  await sub.waitFor();
  assert.deepEqual(diag.errors, []);
  await ctx.close();
});

test('连按两次 → 翻两周（第一页直接提交，再播第二页），最后条带回到原位', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', motion: true });
  await page.waitForSelector('.course');
  await idle(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 10 周'), null, { timeout: 4000 });
  await idle(page);
  assert.equal(await weekLabel(page), '第 10 周');
  assert.equal(await tf(page, '.wk-strip'), 'none');
  assert.equal(await page.locator('.wk-page.prev, .wk-page.next').count(), 0, '静止后邻周卸载');
  assert.deepEqual(diag.errors, []);
  await ctx.close();
});

test('翻周回弹途中再按住拖动：从当前位置接住，拖过一半松手翻到下一周；不残留位移与邻周', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', motion: true }, VIEW.iphone);
  await page.waitForSelector('.course');
  await idle(page);
  const box = await page.locator('.wk').boundingBox();
  const cx = box.x + box.width / 2, y = box.y + 260, w = box.width;
  // 拖 60px 松手 → 开始回弹；回弹途中立刻再按住往左拖过一半
  await touchPath(page, [[cx + 30, y], ...steps(cx + 30, y, cx - 30, y, 4, 30)]);
  await touchPath(page, [[cx + 40, y], ...steps(cx + 40, y, cx - w * 0.45, y, 6, 30)]);
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 9 周'), null, { timeout: 4000 });
  await idle(page);
  assert.equal(await tf(page, '.wk-strip'), 'none');
  assert.equal(await page.locator('.wk-page.prev, .wk-page.next').count(), 0);
  assert.equal(await page.locator('.wk-page:not([inert]) .course').count() > 0, true, '当周课块可点');
  assert.deepEqual(diag.errors, []);
  await ctx.close();
});

test('sheet 中档：向上拖内容区展开到全高；新开的 sheet 用 Tab 走到底部的行也会展开', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', motion: true }, VIEW.iphone);
  await page.locator('button[data-tab="grades"]').first().click();
  await page.locator('.gr-scope').click();
  const panel = page.locator('.layer[data-top] .panel-sheet');
  await page.locator('.gr-scope-sheet').waitFor();
  await idle(page);
  const y0 = await panel.evaluate(e => e.getBoundingClientRect().top);
  assert.ok(y0 > 852 * 0.3, '先停在中档：' + y0);
  const b = await page.locator('.layer[data-top] .sheet-body').boundingBox();
  const sx = b.x + b.width / 2, sy = b.y + 80;
  await touchPath(page, [[sx, sy], ...steps(sx, sy, sx, sy - 300, 6, 16)]);
  await idle(page);
  const y1 = await panel.evaluate(e => e.getBoundingClientRect().top);
  assert.ok(y1 < y0 - 100, '向上拖后展开：' + y0 + ' → ' + y1);
  await page.keyboard.press('Escape');
  await page.locator('.layer').waitFor({ state: 'detached' });
  // 键盘：Tab 到最后一行
  await page.locator('.gr-scope').click();
  await page.locator('.gr-scope-sheet').waitFor();
  await idle(page);
  const last = page.locator('.gr-scope-sheet .row-btn').last();
  for (let i = 0; i < 30 && !(await last.evaluate(e => e === document.activeElement)); i++) await page.keyboard.press('Tab');
  assert.equal(await last.evaluate(e => e === document.activeElement), true, 'Tab 能走到最后一行');
  await idle(page);
  const r = await last.boundingBox();
  assert.ok(r.y + r.height <= 852, '最后一行在屏幕内：' + JSON.stringify(r));
  assert.deepEqual(diag.errors, []);
  await ctx.close();
});

test('iOS 左缘右滑：拖一点松手回弹（下层页重新隐藏）；拖过一半松手出栈（根页面可交互）', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', motion: true }, VIEW.iphone);
  await page.locator('button[data-tab="notices"]').first().click();
  await page.locator('.notices .nrow-btn').first().click();
  const sub = page.locator('.tabview[data-tab="notices"] .stack-page.pushed');
  await sub.waitFor();
  await idle(page);
  const root = page.locator('.tabview[data-tab="notices"] .stack-page[data-depth="0"]');
  await touchPath(page, [[6, 400], ...steps(6, 400, 90, 402, 5, 30)]);
  await idle(page);
  assert.equal(await sub.count(), 1, '回弹：子页还在');
  assert.equal(await sub.evaluate(e => e.style.transform || 'none'), 'none');
  assert.equal(await root.evaluate(e => e.hidden), true, '下层页重新隐藏');
  await touchPath(page, [[6, 400], ...steps(6, 400, 300, 404, 8, 30)]);
  await idle(page);
  assert.equal(await sub.count(), 0, '出栈');
  assert.equal(await root.evaluate(e => [e.hidden, e.inert, e.style.transform || 'none'].join('|')), 'false|false|none');
  await page.locator('.notices .nrow-btn').first().click();
  await sub.waitFor();
  assert.deepEqual(diag.errors, []);
  await ctx.close();
});
