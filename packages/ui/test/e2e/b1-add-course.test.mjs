// ui-B1：v1 课表网格的格子没有 data-d/data-p，双击/长按空白格添加课程完全无反应。
// 新 UI：鼠标双击、触摸双击、长按空白格都会打开「添加课程」，并预填星期/节次（相邻空节成对）/本周。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, startServer, open, VIEW, blankCell, longPress } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

const formSeed = async page => {
  await page.waitForSelector('.course-form', { timeout: 3000 });
  const hint = await page.locator('.cf-hint').innerText();
  const pressed = await page.locator('.wchip[aria-pressed=true]').allInnerTexts();
  return { hint, pressed, title: await page.locator('.sheet-head h2, .layer-sheet h2').first().innerText() };
};

test('ui-B1 桌面：双击空白格打开预填的添加课程', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'macos' });
  // 周一第 3 节空（第 3–4 节都空 → 预填 3–4 节）
  assert.equal(await page.locator('.cell[data-d="1"][data-p="3"]').count(), 1, '格子带 data-d/data-p');
  const { x, y } = await blankCell(page, 1, 3);
  await page.mouse.dblclick(x, y);
  const f = await formSeed(page);
  assert.equal(f.title, '添加课程');
  assert.match(f.hint, /周一 第3-4节、第 8 周/);
  assert.deepEqual(f.pressed, ['8']);
  await ctx.close();
});

test('ui-B1 桌面：单击空白格只给提示，不打开表单；双击课程块不触发添加', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'windows' });
  const { x, y } = await blankCell(page, 1, 3);
  await page.mouse.click(x, y);
  await page.waitForSelector('.cell.hint[data-hint="双击添加课程"]');
  assert.equal(await page.locator('.course-form').count(), 0);
  await page.locator('.course', { hasText: '数据结构' }).first().dblclick();
  await page.waitForSelector('.course-detail');
  assert.equal(await page.locator('.course-form').count(), 0);
  await ctx.close();
});

test('ui-B1 触摸：双击空白格打开添加课程（奇数节与下一节成对）', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  const { x, y } = await blankCell(page, 1, 7);
  await page.touchscreen.tap(x, y);
  await page.waitForSelector('.cell.hint[data-hint="再点一次或长按添加"]');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.course-form').count(), 0, '单击只提示');
  await page.touchscreen.tap(x, y);
  await page.touchscreen.tap(x, y);
  const f = await formSeed(page);
  assert.match(f.hint, /周一 第7-8节/);
  await ctx.close();
});

test('ui-B1 触摸：长按空白格打开添加课程；偶数节向上配对', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'android' }, VIEW.pixel);
  const { x, y } = await blankCell(page, 3, 4);
  await longPress(page, x, y);
  const f = await formSeed(page);
  assert.match(f.hint, /周三 第3-4节/);
  await ctx.close();
});

test('ui-B1 添加后课块出现在对应格子，并可撤销', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'linux' });
  const { x, y } = await blankCell(page, 1, 3);
  await page.mouse.dblclick(x, y);
  await page.waitForSelector('.course-form');
  await page.getByLabel('课程名').fill('读书会');
  await page.getByRole('button', { name: '添加课程' }).click();
  await page.waitForSelector('.course:has-text("读书会")');
  const pos = await page.locator('.course', { hasText: '读书会' }).evaluate(el => { const s = getComputedStyle(el); return [s.gridRowStart, s.gridRowEnd, s.gridColumnStart].join(' '); });
  assert.equal(pos, '4 6 2', '第 3–4 节（网格第 4–5 行）、周一（第 2 列）');
  await page.getByRole('button', { name: '撤销' }).click();
  await page.waitForSelector('.course:has-text("读书会")', { state: 'detached' });
  await ctx.close();
});

test('窄屏课表：空周末列隐藏、有课列照常显示；可经「…」菜单添加周末课程并立即显出该列', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  await page.waitForSelector('.wk-grid');
  const colVis = () => page.evaluate(() => [6, 7].map(d => getComputedStyle(document.querySelector(`.wk-grid .hcell[data-d="${d}"]`)).display !== 'none'));
  // 第 8 周周六有课、周日无课：窄屏只隐藏周日
  assert.deepEqual(await colVis(), [true, false], '第 8 周窄屏应显示周六、隐藏空周日');
  // 切到第 1 周（周六、周日均无课）：窄屏隐藏整个周末
  await page.locator('.wk-title').click();
  await page.getByRole('menuitemradio', { name: /^第 1 周/ }).click();
  await page.waitForFunction(() => document.querySelector('.wk-grid')?.getAttribute('data-sat') === '0');
  assert.deepEqual(await colVis(), [false, false], '第 1 周窄屏应隐藏周六与周日');
  // 经课表「…」菜单添加周日自定义课程，周日列立即出现
  await page.getByRole('button', { name: '更多课表操作' }).click();
  await page.getByRole('menuitem', { name: /添加课程/ }).click();
  await page.waitForSelector('.course-form');
  await page.getByLabel('课程名').fill('周末自习');
  await page.getByRole('radiogroup', { name: '星期' }).getByRole('radio', { name: '日' }).click();
  await page.getByRole('button', { name: '添加课程' }).click();
  await page.waitForSelector('.course:has-text("周末自习")');
  assert.deepEqual(await colVis(), [false, true], '添加周日课程后周日列应显示');
  await ctx.close();
});
