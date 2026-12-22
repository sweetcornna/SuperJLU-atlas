// 搜索（⌘/Ctrl+K、底栏圆钮）、日视图、从空档直达空教室查询。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, startServer, open, VIEW, weekLabel } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });
const input = page => page.locator('.ask-input');
async function clean(diag, ctx) {
  assert.deepEqual(diag.errors, []);
  assert.deepEqual(diag.external, []);
  assert.deepEqual(await diag.cspNow(), []);
  await ctx.close();
}

test('桌面：⌘K 打开并聚焦，再按关闭且焦点归还；Esc 先清空再关闭', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.locator('.side-item[data-tab="schedule"]').focus();
  await page.keyboard.press('Meta+k');
  await input(page).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'ask-input');
  assert.ok(await page.locator('#shell').evaluate(e => e.inert), '背景不可操作');
  await page.keyboard.press('Meta+k');
  await input(page).waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.tab), 'schedule');
  await page.keyboard.press('Meta+k');
  await input(page).fill('绩点');
  await page.keyboard.press('Escape');
  assert.equal(await input(page).inputValue(), '');
  await page.keyboard.press('Escape');
  await input(page).waitFor({ state: 'detached' });
  await clean(diag, ctx);
});

test('Windows：Ctrl+K；直接回答绩点并打开成绩页；方向键选中项同步到 aria-activedescendant', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows' });
  await page.keyboard.press('Control+k');
  await input(page).fill('绩点');
  const main = page.locator('.ask-answer .ask-main');
  await main.waitFor();
  const shown = await main.innerText();
  assert.match(shown, /^\d\.\d{3}$/);
  await page.keyboard.press('Enter');
  await input(page).waitFor({ state: 'detached' });
  await page.locator('.gr-stat.big dd').waitFor();
  assert.equal(await page.locator('.gr-stat.big dd').innerText(), shown, '与成绩页同一口径');
  await page.keyboard.press('Control+k');
  await input(page).fill('数据');
  await page.locator('[role=option]').nth(1).waitFor();
  await page.keyboard.press('ArrowDown');
  const id = await input(page).getAttribute('aria-activedescendant');
  assert.equal(await page.locator('#' + id).getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[role=option][aria-selected=true]').count(), 1);
  await input(page).fill('没有这种东西xyz');
  assert.match(await page.locator('.ask-none').innerText(), /没有找到/);
  await clean(diag, ctx);
});

test('手机：底栏圆钮打开，输入框在下半屏；“明天”直接列课，点进去是那天的日视图', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  await page.getByRole('button', { name: '搜索', exact: true }).tap();
  await input(page).waitFor();
  const box = await input(page).boundingBox();
  assert.ok(box.y > VIEW.iphone.viewport.height / 2, '输入框靠近拇指：' + box.y);
  await input(page).fill('明天');
  await page.locator('.ask-answer', { hasText: '10月28日 周三' }).tap();
  await input(page).waitFor({ state: 'detached' });
  await page.locator('.agenda').waitFor();
  assert.match(await page.locator('.page.schedule .page-sub').innerText(), /10月28日 周三/);
  await page.locator('.today-btn.float').tap();
  assert.match(await page.locator('.page.schedule .page-sub').innerText(), /10月27日 周二 · 今天/);
  assert.equal(await page.locator('.today-btn').count(), 0);
  await clean(diag, ctx);
});

test('手机：日视图的选择重开后还在；点星期换天；空档带着日期与节次去查空教室', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android' }, VIEW.pixel);
  await page.getByRole('radio', { name: '日', exact: true }).tap();
  await page.locator('.agenda').waitFor();
  assert.equal(await page.locator('.ag-item.is-now').count(), 1, '10:20 正在上一节');
  assert.equal(await page.locator('.ds-day[aria-pressed=true]').innerText().then(s => /27/.test(s)), true);
  const find = page.locator('.ag-find').first();
  if (!(await find.count())) await page.locator('.ds-day').nth(3).tap();
  await page.locator('.ag-find').first().tap();
  await page.locator('.rooms-sum h2').waitFor();
  assert.match(await page.locator('.rooms-scope').innerText(), /第 \d+–\d+ 节/);
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  await page.locator('button[data-tab="schedule"]').tap();
  await page.locator('.agenda').waitFor();
  assert.equal(await page.getByRole('radio', { name: '日', exact: true }).getAttribute('aria-checked'), 'true', '重开后仍是日视图');
  await clean(diag, ctx);
});

test('搜索“空教室 5-6节”直接出结果，条件已填好', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.keyboard.press('Meta+k');
  await input(page).fill('明天 空教室 5-6节');
  await page.keyboard.press('Enter');
  await page.locator('.rooms-sum h2').waitFor();
  assert.deepEqual(await page.locator('.rcell[aria-pressed=true] b').allInnerTexts(), ['5', '6']);
  assert.equal(await page.locator('#rooms-date').inputValue(), '2026-10-28');
  await clean(diag, ctx);
});

test('手机：点表单底部的查询后回到顶部，先看到“找到 N 间”', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  await page.locator('button[data-tab="rooms"]').tap();
  await page.locator('.rooms-go').tap();
  await page.locator('.rooms-sum h2').waitFor();
  assert.equal(await page.locator('.tabview[data-tab="rooms"] .stack-page').first().evaluate(e => e.scrollTop), 0);
  const box = await page.locator('.rooms-sum h2').boundingBox(), bar = await page.locator('.page.rooms .nav-bar').boundingBox();
  assert.ok(box.y >= bar.y + bar.height - 1 && box.y < VIEW.iphone.viewport.height / 2, '结果标题在首屏：' + box.y);
  await clean(diag, ctx);
});

test('连按两下方向键翻两周（跟随今天的逻辑不会把第二下拉回来）', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.getByRole('button', { name: '上一周' }).click();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  assert.equal(await weekLabel(page), '第 9 周');
  await clean(diag, ctx);
});
