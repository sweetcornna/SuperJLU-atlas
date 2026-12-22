// WebKit（iOS / macOS 的 WKWebView 同源内核）冒烟：严格 CSP 零违规、ui-B1 双击加课、tab 保留 DOM、sheet 打开关闭。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, canLaunch, startServer, open, VIEW, blankCell } from './helpers.mjs';

let browser, srv, ok;
before(async () => { ok = await canLaunch('webkit'); if (ok) browser = await launch('webkit'); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

test('WebKit · macOS：CSP 零违规、双击空白格加课（ui-B1）、tab 切换保留 DOM', async t => {
  if (!ok) { t.skip('webkit 未安装'); return; }
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  const { x, y } = await blankCell(page, 1, 3);
  await page.mouse.dblclick(x, y);
  await page.waitForSelector('.course-form');
  assert.match(await page.locator('.cf-hint').innerText(), /周一 第3-4节/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.course-form', { state: 'detached' });
  for (const id of ['grades', 'notices', 'more', 'schedule']) await page.locator(`.side-item[data-tab="${id}"]`).click();
  assert.equal(await page.locator('.tabview').count(), 4);
  assert.deepEqual(await diag.cspNow(), []);
  assert.deepEqual(diag.external, []);
  assert.deepEqual(diag.errors, []);
  await ctx.close();
});

test('WebKit · iOS 尺寸：课程详情 sheet 打开、返回事件关闭，CSP 零违规', async t => {
  if (!ok) { t.skip('webkit 未安装'); return; }
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', scheme: 'dark' }, { ...VIEW.iphone, isMobile: false });
  await page.locator('.course', { hasText: '数据结构' }).first().click();
  await page.waitForSelector('.course-detail');
  await page.evaluate(() => window.__mockHost.emit({ type: 'back' }));
  await page.waitForSelector('.course-detail', { state: 'detached' });
  assert.deepEqual(await diag.cspNow(), []);
  assert.deepEqual(diag.errors, []);
  await ctx.close();
});

test('WebKit · 通知：未读点不压住标题第一个字，标题折行时第二行回到页边', async t => {
  if (!ok) { t.skip('webkit 未安装'); return; }
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios' }, { ...VIEW.iphone, isMobile: false });
  await page.locator('[data-tab=notices]').first().click();
  await page.locator('.nrow.unread').first().waitFor();
  const gaps = await page.locator('.nrow.unread').evaluateAll(rows => rows.map(r => {
    const range = document.createRange(); range.selectNodeContents(r.querySelector('.nrow-t'));
    const lines = [...range.getClientRects()], dot = r.querySelector('.nrow-dot').getBoundingClientRect(), left = r.getBoundingClientRect().left;
    return { gap: lines[0].left - dot.right, second: lines[1] ? lines[1].left - left : 0 };
  }));
  assert.ok(gaps.length > 3 && gaps.every(g => g.gap >= 6 && Math.abs(g.second) < 1), JSON.stringify(gaps));
  assert.deepEqual(diag.errors, []);
  await ctx.close();
});
