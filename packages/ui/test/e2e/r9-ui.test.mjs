// R9 前端审查（UI9-1..4、AN9-1）按用户操作路径的复现与回归。FakeApp + 内存宿主，不联网。
// 真实核心才能复现的档案切换（UI9-1 退出登录后撤销落到未登录档案、UI9-3 核心把整批结果标成 stale）另见 r9-ui-real.test.mjs。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, startServer, open, VIEW } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

const faults = (page, f) => page.evaluate(v => window.__mockHost.prefs.set('fake_faults', v), f);
const calls = (page, op) => page.evaluate(o => window.__mockHost.calls.filter(c => c.op === o).map(c => c.args), op);
const live = page => page.locator('.toast:not(.leaving)');
const liveTexts = page => live(page).allInnerTexts().then(a => a.map(s => s.replace(/\s+/g, ' ').trim()));
async function clean(diag, ctx) {
  assert.deepEqual(await diag.cspNow(), [], 'CSP 零违规');
  assert.deepEqual(diag.external, [], '零外部请求');
  assert.deepEqual(diag.errors, [], '零控制台错误');
  await ctx.close();
}
async function more(page) {
  await page.evaluate(() => { window.open = () => null; });
  await page.locator('[data-tab="more"]').first().click();
  await page.waitForSelector('.account-card');
}
async function logout(page) {
  await more(page);
  await page.locator('.account-card .account-row').click(); // 退出登录在「账号」子页
  await page.locator('.stack-page.pushed').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.panel').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.account-card', { hasText: '未登录' }).waitFor();
}
async function loginSaved(page) {
  await page.locator('form.login').waitFor();
  await page.locator('#login-user').fill('zhangsan2124');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.locator('#login-code').fill('123456');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.locator('form.login').waitFor({ state: 'detached' });
}
async function importText(page, doc) {
  await page.getByRole('button', { name: /导入课表修改/ }).click();
  await page.locator('#import-text').fill(JSON.stringify(doc));
  await page.locator('.panel .btn-primary', { hasText: /^导入 \d+ 项$/ }).click();
}
async function exported(page) {
  await page.getByRole('button', { name: /复制备份文本/ }).click();
  await page.waitForFunction(() => window.__clip?.length);
  return JSON.parse(await page.evaluate(() => window.__clip.pop()));
}
const OLD = '2025-2026-2';
const add = (id, name, weekday = 6) => ({ id, op: 'add', course: { name, teacher: '', location: '图书馆', weekday, start: 3, end: 4, weeks: [8] } });

// ---------------- UI9-1 ----------------
test('UI9-1 课表「本周不上」后退出登录：旧撤销提示随档案切换收起，淡出时点到也不撤销', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.locator('.course', { hasText: '操作系统' }).first().click();
  await page.getByRole('button', { name: '本周不上' }).click();
  await live(page).filter({ hasText: '「操作系统」已标记为不上' }).waitFor();
  await logout(page);
  // 刚切换时提示可能还在淡出（按钮仍在 DOM 里）：点下去也不能撤销
  await page.evaluate(() => document.querySelector('.toast .toast-action')?.click());
  await page.waitForTimeout(400);
  assert.equal(await live(page).filter({ hasText: '已标记为不上' }).count(), 0, '旧撤销提示已收起');
  assert.equal(await page.getByRole('button', { name: '撤销', exact: true }).count(), 0);
  await page.locator('[data-tab="schedule"]').first().click();
  assert.equal(await page.locator('.course', { hasText: '操作系统' }).count(), 0, '没有被撤销');
  await clean(diag, ctx);
});

// ---------------- UI9-2 ----------------
test('UI9-2 只含其他学期的备份：写入后提示「已导入 N 项（其中 N 项属于其他学期）」并可撤销，撤销还原该学期原有的修改', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.evaluate(() => { const w = window.__mockHost.clipboard.write; window.__clip = []; window.__mockHost.clipboard.write = (t, o) => { window.__clip.push(t); return w(t, o); }; });
  await more(page);
  await importText(page, { version: 2, terms: { [OLD]: [add('o1', '旧学期甲'), add('o2', '旧学期乙')] } });
  await live(page).filter({ hasText: '已导入 2 项（其中 2 项属于其他学期）' }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('.panel').count(), 0, '写入成功：关闭导入表单');
  // 再导入一份同学期的备份（替换），然后撤销这次导入
  await importText(page, { version: 2, terms: { [OLD]: [add('o3', '旧学期丙')] } });
  const t = live(page).filter({ hasText: '已导入 1 项（其中 1 项属于其他学期）' });
  await t.waitFor({ timeout: 3000 });
  await t.getByRole('button', { name: '撤销' }).click();
  await live(page).filter({ hasText: '已撤销这次导入' }).waitFor();
  assert.deepEqual((await exported(page)).terms[OLD].map(o => o.id), ['o1', 'o2'], '撤销后回到导入前该学期的 2 项');
  await clean(diag, ctx);
});

test('UI9-2 部分导入：用本次导入的撤销替换旧提示并列出提示原文（UI10-3）；撤销还原的是这次导入', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.locator('.course', { hasText: '操作系统' }).first().click();
  await page.getByRole('button', { name: '本周不上' }).click();
  await live(page).filter({ hasText: '「操作系统」已标记为不上' }).waitFor();
  await more(page);
  await importText(page, { version: 1, ops: [add('a1', '自习', 7), { id: 'h1', op: 'hide', target: '不存在的课|1|1-2' }] });
  const b = page.locator('.panel .banner', { hasText: '已导入 2 项，有 1 条提示' });
  await b.waitFor({ timeout: 3000 });
  assert.match(await b.innerText(), /不存在的课/);
  await page.locator('.panel').getByRole('button', { name: '完成' }).click();
  assert.deepEqual(await liveTexts(page), ['已导入 2 项课表修改 撤销'], '旧提示（操作系统）连同撤销按钮被替换');
  await live(page).getByRole('button', { name: '撤销' }).click();
  await live(page).filter({ hasText: '已撤销这次导入' }).waitFor();
  await page.locator('[data-tab="schedule"]').first().click();
  assert.equal(await page.locator('.course', { hasText: '自习' }).count(), 0, '导入的课被撤销');
  assert.equal(await page.locator('.course', { hasText: '操作系统' }).count(), 0, '导入前的「本周不上」仍然生效');
  await clean(diag, ctx);
});

// ---------------- UI9-3 ----------------
test('UI9-3 同步中途退出登录：收起「正在同步」，旧任务结束后不提示「同步完成」', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', latency: 600 });
  await page.locator('.side-sync-btn').click();
  await page.locator('.side-sync-btn', { hasText: '正在同步' }).waitFor();
  await page.evaluate(() => {
    window.__seen = [];
    new MutationObserver(() => { for (const t of document.querySelectorAll('.toast')) window.__seen.push(t.textContent); }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.locator('[data-tab="more"]').first().click();
  await page.locator('.account-card .account-row').click(); // 退出登录在「账号」子页
  await page.locator('.stack-page.pushed').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.panel').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.account-card', { hasText: '未登录' }).waitFor();
  assert.equal(await live(page).filter({ hasText: '正在同步' }).count(), 0, '旧同步提示已收起');
  await page.waitForTimeout(1600); // 等旧任务全部返回（最慢的模块 600 × 2.35 ms）
  assert.deepEqual((await page.evaluate(() => window.__seen)).filter(s => /同步完成/.test(s)), [], '没有提示同步完成');
  assert.equal(await page.locator('.side-sync-btn .side-label').innerText(), '未登录');
  await clean(diag, ctx);
});

// ---------------- UI9-4 ----------------
test('UI9-4 空教室查询遇到会话过期 → 结果区「重新登录」→ 登录成功后结果区不再显示过期，查询条件保留，可直接重查', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.locator('[data-tab="rooms"]').first().click();
  await page.waitForSelector('.rooms-form');
  await page.getByRole('radio', { name: '前卫南区' }).click();
  await faults(page, { roomsQuery: 'session' });
  await page.getByRole('button', { name: '查询空教室' }).click();
  const expired = page.locator('.rooms-results .banner', { hasText: '登录已过期' });
  await expired.waitFor();
  await faults(page, {});
  await expired.getByRole('button', { name: '重新登录' }).click();
  await loginSaved(page);
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.rooms-results', { hasText: '登录已过期' }).count(), 0, '结果区不再显示登录已过期');
  assert.equal(await page.getByRole('radio', { name: '前卫南区' }).getAttribute('aria-checked'), 'true', '查询条件保留');
  await page.getByRole('button', { name: '查询空教室' }).click();
  await page.waitForSelector('.rooms-sum h2', { timeout: 3000 });
  assert.match(await page.locator('.rooms-sum h2').innerText(), /找到 \d+ 间空教室/);
  await clean(diag, ctx);
});

// ---------------- AN9-1 ----------------
test('AN9-1 Android「锁屏显示下一节课」：开启前请求通知权限，拒绝则保持关闭并提示去系统设置；授权后才开启', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android', seed: 'empty' }, VIEW.pixel);
  await more(page);
  const sw = page.getByRole('switch', { name: '锁屏显示下一节课' });
  assert.equal(await sw.getAttribute('aria-checked'), 'false');
  await page.evaluate(() => { window.__mockHost.notify.permission = async r => { window.__mockHost.calls.push({ op: 'notify.permission', args: [r] }); return 'denied'; }; });
  await sw.click();
  await page.locator('.toast', { hasText: '没有通知权限' }).waitFor({ timeout: 3000 });
  assert.deepEqual((await calls(page, 'notify.permission')).at(-1), [true], '开启前请求了权限');
  assert.equal(await sw.getAttribute('aria-checked'), 'false', '未授权：保持关闭');
  await page.evaluate(() => { window.__mockHost.notify.permission = async () => 'granted'; });
  await sw.click();
  await page.waitForFunction(() => document.querySelector('[role=switch][aria-label="锁屏显示下一节课"]')?.getAttribute('aria-checked') === 'true');
  // 关闭不需要权限
  await page.evaluate(() => { window.__mockHost.notify.permission = async () => { throw new Error('关闭时不应请求权限'); }; });
  await sw.click();
  await page.waitForFunction(() => document.querySelector('[role=switch][aria-label="锁屏显示下一节课"]')?.getAttribute('aria-checked') === 'false');
  await clean(diag, ctx);
});
