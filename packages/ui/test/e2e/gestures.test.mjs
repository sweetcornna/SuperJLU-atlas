// 翻周手势（2026-12 重设计：跟手分页）：横向拖动时课表 1:1 跟手，松手按位移 + 速度过半翻周、不到一半回弹（与系统分页一致）；
// 轻扫距离不够、整体斜向、竖滑都不翻周。另测触控板横向滚动、按钮与方向键。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, startServer, open, VIEW, touchPath, weekLabel } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

async function mobile() {
  const r = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  const box = await r.page.locator('.wk').boundingBox();
  return { ...r, cx: box.x + box.width / 2, y: box.y + 260, w: box.width };
}
const steps = (x0, y0, x1, y1, n, wait = 0) => Array.from({ length: n }, (_, i) => [x0 + ((x1 - x0) * (i + 1)) / n, y0 + ((y1 - y0) * (i + 1)) / n, wait]);

test('明确的左划快划 → 下一周；右划 → 上一周', async () => {
  const { page, ctx, cx, y } = await mobile();
  assert.equal(await weekLabel(page), '第 8 周');
  await touchPath(page, [[cx + 120, y], ...steps(cx + 120, y, cx - 120, y + 6, 6)]);
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 9 周'));
  await touchPath(page, [[cx - 120, y], ...steps(cx - 120, y, cx + 120, y - 4, 6)]);
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 8 周'));
  await ctx.close();
});

test('轻扫（距离不够）不翻周', async () => {
  const { page, ctx, cx, y } = await mobile();
  await touchPath(page, [[cx + 30, y], ...steps(cx + 30, y, cx - 40, y, 4)]);
  await page.waitForTimeout(250);
  assert.equal(await weekLabel(page), '第 8 周');
  await ctx.close();
});

test('慢慢拖：不到一半松手回弹不翻周；拖过一半松手翻到下一周（跟手分页）', async () => {
  const { page, ctx, cx, y, w } = await mobile();
  await touchPath(page, [[cx + 60, y], ...steps(cx + 60, y, cx - 60, y, 8, 140)]);
  await page.waitForTimeout(400);
  assert.equal(await weekLabel(page), '第 8 周');
  assert.equal(await page.evaluate(() => document.querySelector('.wk-strip').style.transform || 'none'), 'none', '回弹到原位');
  await touchPath(page, [[cx + w * 0.3, y], ...steps(cx + w * 0.3, y, cx - w * 0.3, y, 8, 140)]);
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 9 周'));
  await ctx.close();
});

test('斜划（纵向分量大）不翻周', async () => {
  const { page, ctx, cx, y } = await mobile();
  await touchPath(page, [[cx + 110, y], ...steps(cx + 110, y, cx - 110, y - 140, 6)]);
  await page.waitForTimeout(250);
  assert.equal(await weekLabel(page), '第 8 周');
  await ctx.close();
});

test('竖向滑动只滚动页面，不翻周', async () => {
  const { page, ctx, cx, y } = await mobile();
  const sc = () => page.evaluate(() => document.querySelector('.tabview:not([hidden]) .stack-page:not([hidden])').scrollTop);
  const before = await sc();
  await touchPath(page, [[cx, y + 150], ...steps(cx, y + 150, cx + 10, y - 150, 8, 16)]);
  await page.waitForTimeout(400);
  assert.equal(await weekLabel(page), '第 8 周');
  assert.ok((await sc()) > before, '页面发生了滚动');
  await ctx.close();
});

test('桌面：鼠标拖动不翻周；触控板横向滚动、按钮、方向键、T 回本周', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'macos' });
  const box = await page.locator('.wk').boundingBox();
  await page.mouse.move(box.x + 700, box.y + 300);
  await page.mouse.down(); await page.mouse.move(box.x + 300, box.y + 305, { steps: 4 }); await page.mouse.up();
  assert.equal(await weekLabel(page), '第 8 周');
  await page.mouse.move(box.x + 500, box.y + 300);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(60, 0);
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 9 周'));
  await page.getByRole('button', { name: '上一周' }).click();
  assert.equal(await weekLabel(page), '第 8 周');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  assert.equal(await weekLabel(page), '第 10 周');
  assert.equal(await page.getByRole('button', { name: '本周' }).count(), 1);
  await page.keyboard.press('t');
  assert.equal(await weekLabel(page), '第 8 周');
  await ctx.close();
});
