// 课表页各状态：空（只有一个空状态，对照 ui-B9 类问题）、缺开学日期、加载骨架、同步失败横幅；以及严格 CSP 零违规、零外部请求。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, startServer, open, VIEW } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

test('空课表：只出现一个空状态，给出登录/手动添加/演示三个出口', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'ios', seed: 'empty' }, VIEW.iphone);
  const view = page.locator('.tabview[data-tab="schedule"]');
  assert.equal(await view.locator('.empty').count(), 1);
  assert.equal(await view.locator('.empty-title').innerText(), '还没有课表');
  assert.deepEqual(await view.locator('.empty-actions .btn-label').allInnerTexts(), ['登录并同步', '手动添加', '先看看演示']);
  assert.equal(await view.locator('.wk-grid').count(), 0);
  await page.getByRole('button', { name: '先看看演示' }).click();
  await page.waitForSelector('.course');
  assert.equal(await page.locator('.demo-pill').count(), 1);
  await ctx.close();
});

test('ui-B9：没有课的周来回翻，空提示始终只有一段', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'macos', hash: '#/schedule/week/17' });
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 17 周'));
  for (const k of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'ArrowRight']) await page.keyboard.press(k);
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 20 周'));
  assert.equal(await page.locator('.course').count(), 0);
  assert.equal(await page.locator('.wk-none').count(), 1);
  assert.equal(await page.locator('.empty').count(), 0);
  await ctx.close();
});

test('缺开学日期：提示设置，设置后出现周视图', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'macos', seed: 'noterm' });
  assert.equal(await page.locator('.empty-title').innerText(), '还不知道开学日期');
  await page.getByRole('button', { name: '设置开学日期' }).click();
  await page.getByLabel('第 1 周周一').fill('2026-09-07');
  await page.getByRole('button', { name: '保存' }).click();
  await page.waitForSelector('.wk-grid');
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 8 周'), null, { timeout: 3000 });
  await ctx.close();
});

test('加载中：先骨架屏（aria-busy），同步完成后出现课程', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'android', seed: 'loading', latency: 900 }, VIEW.pixel);
  assert.equal(await page.locator('.wk-skel[aria-busy=true]').count(), 1);
  await page.waitForSelector('.course', { timeout: 8000 });
  assert.equal(await page.locator('.wk-skel').count(), 0);
  await ctx.close();
});

test('同步失败：保留旧课表并显示横幅', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'linux', seed: 'error' });
  await page.waitForSelector('.banner');
  assert.match(await page.locator('.banner').innerText(), /登录已过期/);
  assert.ok((await page.locator('.course').count()) > 5);
  await ctx.close();
});

for (const [name, opts, view] of [['ios', { platform: 'ios' }, VIEW.iphone], ['android-dark', { platform: 'android', scheme: 'dark' }, VIEW.pixel], ['windows', { platform: 'windows' }, VIEW.desktop]]) {
  test(`严格 CSP 零违规、零外部请求、零控制台错误（${name}）`, async () => {
    const { page, ctx, diag } = await open(browser, srv.url, opts, view);
    const tabs = await page.locator('[data-tab]').evaluateAll(els => [...new Set(els.filter(e => e.tagName === 'BUTTON').map(e => e.dataset.tab))]);
    for (const t of tabs) { await page.locator(`button[data-tab="${t}"]`).first().click(); await page.waitForTimeout(60); }
    await page.locator(`button[data-tab="schedule"]`).first().click();
    await page.locator('.course').first().click();
    await page.waitForSelector('.course-detail');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '更多课表操作' }).click();
    await page.waitForSelector('[role=menu]');
    await page.keyboard.press('Escape');
    const csp = await diag.cspNow();
    assert.deepEqual(csp, []);
    assert.deepEqual(diag.external, []);
    assert.deepEqual(diag.errors, []);
    await ctx.close();
  });
}
