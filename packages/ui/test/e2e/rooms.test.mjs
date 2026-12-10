// 空教室：主路径（条件 → 结果 → 全天视图一致）、不连续多选与 13/14 节（ui-B16）、「数据不完整」不显示残缺结果、
// 技术性错误不外露、登录过期、空结果建议、收藏楼宇持久化且不设上限（ui-B3）、校区记忆（ui-B10）、未登录 / 演示 / 离线 / 字典失败、WebKit。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, canLaunch, startServer, open, VIEW } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

const faults = (page, f) => page.evaluate(v => window.__mockHost.prefs.set('fake_faults', v), f);
const lastPrefs = page => page.evaluate(() => window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_prefs').at(-1)?.args[1] ?? null);
async function rooms(page) {
  await page.locator('[data-tab="rooms"]').first().click();
  await page.waitForSelector('.rooms-form');
}
const period = (page, n) => page.getByRole('button', { name: new RegExp('^第 ' + n + ' 节') });
async function pick(page, ns) {
  for (const n of [3, 4]) if ((await period(page, n).getAttribute('aria-pressed')) === 'true') await period(page, n).click(); // 清掉默认（10:20 → 第 3–4 节）
  for (const n of ns) await period(page, n).click();
}
const go = page => page.getByRole('button', { name: '查询空教室' }).click();
async function clean(diag, ctx) {
  assert.deepEqual(await diag.cspNow(), [], 'CSP 零违规');
  assert.deepEqual(diag.external, [], '零外部请求');
  assert.deepEqual(diag.errors, [], '零控制台错误');
  await ctx.close();
}

test('主路径：默认按当前时间选节次 → 选校区查询 → 按楼分组 → 点教室打开全天视图，查询节次在全天视图里都是空闲', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await rooms(page);
  assert.equal(await period(page, 3).getAttribute('aria-pressed'), 'true', '10:20 默认第 3–4 节');
  assert.equal(await period(page, 4).getAttribute('aria-pressed'), 'true');
  await page.getByRole('radio', { name: '前卫南区' }).click();
  await go(page);
  await page.waitForSelector('.rooms-sum h2');
  const sum = await page.locator('.rooms-sum').innerText();
  assert.match(sum, /找到 \d+ 间空教室[\s\S]*今天 周二 · 第 3–4 节 · 前卫南区 · 全部楼宇/);
  const n = +/找到 (\d+)/.exec(sum)[1];
  assert.equal(await page.locator('.rooms-results .row').count(), n);
  const first = page.locator('.rooms-results .row').first();
  const name = (await first.locator('.row-title').textContent()).trim();
  await first.click();
  await page.waitForSelector('.stack-page.pushed .rday');
  assert.equal(await page.locator('.rday thead th').count(), 15, '1–14 节 + 教室列');
  const focus = page.locator('.rday tr.focus');
  assert.equal((await focus.locator('th').innerText()).trim(), name);
  const cls = await focus.locator('td').evaluateAll(tds => tds.map(td => td.className));
  assert.match(cls[2], /free/); assert.match(cls[3], /free/);
  assert.match(cls[2], /sel/, '查询的节次描边');
  assert.match(await page.locator('.rday-focus').innerText(), /节空闲|全天空闲/);
  await page.getByRole('radio', { name: '明天' }).click();
  await page.waitForFunction(() => document.querySelector('.stack-page.pushed .page-head')?.textContent.includes('明天'));
  await page.waitForSelector('.stack-page.pushed .rday');
  await clean(diag, ctx);
});

test('ui-B16：不连续多选（第 1、3、13、14 节）拆段查询取交集，结果在全天视图里每一段都空闲', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows' });
  await rooms(page);
  await pick(page, [1, 3, 13, 14]);
  assert.match(await page.locator('.rooms-form legend', { hasText: '节次' }).innerText(), /第 1、3、13–14 节/);
  await page.getByRole('radio', { name: '前卫南区' }).click();
  await page.getByRole('button', { name: '经信楼' }).click();
  await go(page);
  await page.waitForSelector('.rooms-sum h2');
  const rows = page.locator('.rooms-results .row');
  const count = await rows.count();
  assert.ok(count > 0, '演示数据里经信楼应有满足条件的教室');
  for (let i = 0; i < count; i++) {
    await rows.nth(i).click();
    await page.waitForSelector('.stack-page.pushed .rday tr.focus');
    const cls = await page.locator('.rday tr.focus td').evaluateAll(tds => tds.map(td => td.className));
    for (const p of [1, 3, 13, 14]) assert.match(cls[p - 1], /free/, `第 ${i + 1} 间在第 ${p} 节应空闲`);
    await page.locator('.stack-page.pushed .back-btn').click();
    await page.waitForSelector('.stack-page.pushed', { state: 'detached' });
  }
  await clean(diag, ctx);
});

test('「数据不完整」：分页不全时只显示「数据不完整」并清掉之前的结果；技术性错误不外露；登录过期给重新登录；空结果给放宽建议', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'linux' });
  await rooms(page);
  await page.getByRole('radio', { name: '前卫南区' }).click();
  await go(page);
  await page.waitForSelector('.rooms-results .row');
  await faults(page, { roomsQuery: 'incomplete' });
  await go(page);
  await page.locator('.rooms-results .banner', { hasText: '数据不完整' }).waitFor();
  assert.equal(await page.locator('.rooms-results .row').count(), 0, '绝不显示残缺或旧的结果');
  assert.equal(await page.locator('.rooms-sum').count(), 0);
  await faults(page, { roomsQuery: 'tech' });
  await page.locator('.rooms-results .banner button', { hasText: '重试' }).click();
  await page.locator('.rooms-results .banner', { hasText: '学校系统暂时故障' }).waitFor();
  const txt = await page.locator('.rooms-results .banner').innerText();
  assert.doesNotMatch(txt, /HTTP|502|Traceback|\.do/);
  await faults(page, { roomsQuery: 'session' });
  await go(page);
  await page.locator('.rooms-results .banner', { hasText: '登录已过期' }).locator('button', { hasText: '重新登录' }).click();
  await page.locator('form.login').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('form.login').waitFor({ state: 'detached' });
  await faults(page, { roomsQuery: 'empty' });
  await page.getByRole('radio', { name: '100 座以上' }).click();
  await go(page);
  await page.locator('.rooms-results .empty', { hasText: '没有符合条件的空教室' }).waitFor();
  await faults(page, {});
  await page.getByRole('button', { name: '不限座位再查' }).click();
  await page.waitForSelector('.rooms-results .row');
  assert.equal(await page.getByRole('radio', { name: '不限' }).getAttribute('aria-checked'), 'true');
  await clean(diag, ctx);
});

test('ui-B3 / ui-B10：收藏楼宇写入 prefs.roomFavorites、刷新后仍在且排在最前，80 个也不丢；校区与筛选条件刷新后记得', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android' }, VIEW.pixel);
  await rooms(page);
  await page.getByRole('radio', { name: '前卫南区' }).click();
  await page.getByRole('radio', { name: '50 座以上', exact: true }).click();
  await page.getByRole('button', { name: '收藏楼宇' }).click();
  await page.getByRole('switch', { name: '收藏 逸夫楼' }).click();
  await page.getByRole('switch', { name: '收藏 经信楼' }).click();
  await page.waitForFunction(() => (window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_prefs').at(-1)?.args[1].roomFavorites ?? []).length === 2);
  assert.deepEqual((await lastPrefs(page)).roomFavorites, ['yf', 'jx']);
  await page.keyboard.press('Escape');
  const chips = () => page.locator('.rooms-form fieldset', { hasText: '楼宇' }).locator('.chip').allInnerTexts();
  assert.deepEqual((await chips()).slice(1, 3), ['逸夫楼', '经信楼'], '收藏的在前（按收藏顺序）');
  // 再塞 78 个（模拟大量收藏），刷新后全部还在
  await page.evaluate(() => {
    const p = window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_prefs').at(-1).args[1];
    return window.__mockHost.prefs.set('fake_prefs', { ...p, roomFavorites: [...p.roomFavorites, ...Array.from({ length: 78 }, (_, i) => 'x' + i)] });
  });
  await page.reload();
  // 不用 rooms()：刷新后恢复到教室页、自动查询可能先完成并收起表单；点导航按钮而不是 [data-tab] 的第一个匹配（可能是页面本身，点中央会点进结果行）
  await page.locator('button[data-tab="rooms"]').first().click();
  // 记住了校区：进入页面按上次的条件自动查一次；手机上查到结果后条件收成摘要按钮，摘要写的是这份结果的条件
  await page.waitForSelector('.rooms-results .row');
  const scopeBtn = page.locator('.rooms-scope');
  assert.match(await scopeBtn.innerText(), /前卫南区 · 全部楼宇 · 50 座以上/);
  assert.equal(await scopeBtn.getAttribute('aria-expanded'), 'false');
  await scopeBtn.click();
  assert.equal(await page.getByRole('radio', { name: '前卫南区' }).getAttribute('aria-checked'), 'true', 'ui-B10：校区记得');
  assert.equal(await page.getByRole('radio', { name: '50 座以上', exact: true }).getAttribute('aria-checked'), 'true');
  assert.deepEqual((await chips()).slice(1, 3), ['逸夫楼', '经信楼']);
  await page.getByRole('button', { name: '收藏楼宇' }).click();
  await page.getByRole('switch', { name: '收藏 公教楼一区' }).click();
  await page.waitForFunction(() => (window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_prefs').at(-1)?.args[1].roomFavorites ?? []).length === 81);
  const favs = (await lastPrefs(page)).roomFavorites;
  assert.deepEqual([favs[0], favs[1], favs.at(-1)], ['yf', 'jx', 'gj1']);
  await clean(diag, ctx);
});

test('状态：未登录给登录入口；演示模式说明并可退出；字典读取失败可重试；离线横幅且不能查询', async () => {
  const e = await open(browser, srv.url, { platform: 'ios', seed: 'empty' }, VIEW.iphone);
  await e.page.locator('[data-tab="rooms"]').first().click();
  await e.page.locator('.empty', { hasText: '登录后查询空教室' }).getByRole('button', { name: '登录' }).click();
  await e.page.locator('form.login').waitFor();
  await clean(e.diag, e.ctx);
  const d = await open(browser, srv.url, { platform: 'ios', seed: 'demo' }, VIEW.iphone);
  await d.page.locator('[data-tab="rooms"]').first().click();
  await d.page.locator('.empty', { hasText: '演示模式不能查询空教室' }).waitFor();
  await clean(d.diag, d.ctx);
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await faults(page, { roomsMeta: 'offline' });
  await page.locator('[data-tab="rooms"]').first().click();
  await page.locator('.rooms .empty', { hasText: '没能读取校区与楼宇' }).waitFor();
  await faults(page, {});
  await page.getByRole('button', { name: '重试' }).click();
  await page.waitForSelector('.rooms-form');
  await page.evaluate(() => window.__mockHost.emit({ type: 'network', online: false }));
  await page.locator('.rooms .banner', { hasText: '当前离线' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '查询空教室' }).isDisabled(), true);
  await page.evaluate(() => window.__mockHost.emit({ type: 'network', online: true }));
  await page.locator('.rooms .banner', { hasText: '当前离线' }).waitFor({ state: 'detached' });
  await clean(diag, ctx);
});

test('WebKit：空教室主路径与全天视图', async t => {
  if (!(await canLaunch('webkit'))) { t.skip('webkit 未安装'); return; }
  const wk = await launch('webkit');
  t.after(() => wk.close());
  const { page, ctx, diag } = await open(wk, srv.url, { platform: 'ios' }, VIEW.iphone);
  await rooms(page);
  await page.getByRole('radio', { name: '前卫北区' }).click();
  await go(page);
  await page.waitForSelector('.rooms-results .row');
  await page.locator('.rooms-results .row').first().click();
  await page.waitForSelector('.stack-page.pushed .rday tr.focus');
  await clean(diag, ctx);
});
