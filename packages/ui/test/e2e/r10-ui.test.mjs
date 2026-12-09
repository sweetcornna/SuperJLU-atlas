// R10 前端审查（UI10-2、UI10-3）按用户操作路径的复现与回归。FakeApp + 内存宿主，不联网。
// UI10-3 的「修改已生效、核心仍给提示」只有真实核心会产生（FakeApp 的导入只在失败时给 issue），另见 r10-ui-real.test.mjs。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { relative } from 'node:path';
import { build } from 'esbuild';
import { DIST, options } from '../../scripts/build.mjs';
import { launch, startServer, open, url } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

/** FakeApp 的开发构建（内存产物，带 window.__sj），用来数界面实际发出的核心调用次数。 */
let devFiles;
async function openDev(t, opts) {
  devFiles ??= build({ ...options({ core: 'fake', dev: true, mock: true }), write: false })
    .then(b => new Map(b.outputFiles.map(f => ['/' + relative(DIST, f.path), f.contents])));
  const files = await devFiles;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const request = new URL(route.request().url());
    if (request.origin !== new URL(srv.url).origin) return route.abort();
    const body = files.get(request.pathname);
    return body ? route.fulfill({ body: Buffer.from(body), contentType: request.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' }) : route.continue();
  });
  await page.goto(url(srv.url, opts));
  await page.waitForSelector('html[data-ready]');
  return { page, errors };
}

const faults = (page, f) => page.evaluate(v => window.__mockHost.prefs.set('fake_faults', v), f);
async function clean(diag, ctx) {
  assert.deepEqual(await diag.cspNow(), [], 'CSP 零违规');
  assert.deepEqual(diag.external, [], '零外部请求');
  assert.deepEqual(diag.errors, [], '零控制台错误');
  await ctx.close();
}
async function loginSaved(page) {
  await page.locator('form.login').waitFor();
  await page.locator('#login-user').fill('zhangsan2124');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.locator('#login-code').fill('123456');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.locator('form.login').waitFor({ state: 'detached' });
}

// ---------------- UI10-2 ----------------
test('UI10-2 全天占用页遇到会话过期 → 该页「重新登录」→ 登录成功后清掉过期提示，按原楼宇、原日期重查出占用表', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.locator('[data-tab="rooms"]').first().click();
  await page.waitForSelector('.rooms-form');
  await page.getByRole('radio', { name: '前卫南区' }).click();
  await page.getByRole('button', { name: '查询空教室' }).click();
  await page.waitForSelector('.rooms-sum h2');
  // ① 审查路径：会话过期之后，从已有结果点进一间教室的全天占用（今天）
  await faults(page, { roomsDay: 'session' });
  const first = page.locator('.rooms-results .row').first();
  const room = (await first.locator('.row-title').textContent()).trim();
  await first.click();
  const day = page.locator('.stack-page.pushed');
  const expired = day.locator('.banner', { hasText: '登录已过期' });
  await expired.waitFor();
  const building = (await day.locator('.page-title').innerText()).trim();
  await faults(page, {});
  await expired.getByRole('button', { name: '重新登录' }).click();
  await loginSaved(page);
  await day.locator('.rday').waitFor({ timeout: 3000 });
  assert.equal(await expired.count(), 0, '不再显示登录已过期');
  assert.equal((await day.locator('.page-title').innerText()).trim(), building, '原楼宇');
  assert.match(await day.locator('.page-sub').innerText(), /今天/, '原日期');
  assert.equal((await day.locator('.rday tr.focus th').innerText()).trim(), room, '仍定位到点进来的那间教室');
  // ② 在该页换到「明天」时又过期：重登后按「明天」（该页当前日期，不是打开时的日期）重查
  await faults(page, { roomsDay: 'session' });
  await day.getByRole('radio', { name: '明天' }).click();
  await expired.waitFor(); // 点之前表格在、没有横幅，这里等到的一定是「明天」那次请求的过期
  assert.match(await day.locator('.page-sub').innerText(), /明天/);
  await faults(page, {});
  await expired.getByRole('button', { name: '重新登录' }).click();
  await loginSaved(page);
  await day.locator('.rday').waitFor({ timeout: 3000 });
  assert.equal(await expired.count(), 0, '不再显示登录已过期');
  assert.equal((await day.locator('.page-title').innerText()).trim(), building, '原楼宇');
  assert.match(await day.locator('.page-sub').innerText(), /明天/, '原日期');
  assert.equal(await day.getByRole('radio', { name: '明天' }).getAttribute('aria-checked'), 'true');
  await clean(diag, ctx);
});

test('UI10-2 会话恢复有效（「验证教务会话」，不经登录表单）后，全天占用页同样收起过期提示并按原楼宇、原日期重查', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'error' }); // 启动时教务会话已过期
  await page.locator('[data-tab="rooms"]').first().click();
  await page.waitForSelector('.rooms-form');
  await page.getByRole('radio', { name: '前卫南区' }).click();
  await page.getByRole('button', { name: '查询空教室' }).click();
  await page.waitForSelector('.rooms-sum h2');
  await faults(page, { roomsDay: 'session' });
  await page.locator('.rooms-results .row').first().click();
  const day = page.locator('.stack-page.pushed');
  const expired = day.locator('.banner', { hasText: '登录已过期' });
  await expired.waitFor();
  const building = (await day.locator('.page-title').innerText()).trim();
  await faults(page, {});
  // 到「更多」验证教务会话（会话恢复有效），再回到教室页
  await page.locator('[data-tab="more"]').first().click();
  await page.locator('.account-card .account-row').click(); // 验证会话在「账号」子页
  await page.getByRole('button', { name: '验证教务会话' }).click();
  await page.locator('.toast', { hasText: '教务会话有效' }).waitFor();
  await page.locator('.tabview[data-tab="more"] .stack-page.pushed .back-btn').click();
  await page.locator('.tabview[data-tab="more"] .stack-page.pushed').waitFor({ state: 'detached' });
  await page.locator('[data-tab="rooms"]').first().click();
  await day.locator('.rday').waitFor({ timeout: 3000 });
  assert.equal(await expired.count(), 0, '不再显示登录已过期');
  assert.equal((await day.locator('.page-title').innerText()).trim(), building, '原楼宇');
  assert.match(await day.locator('.page-sub').innerText(), /今天/, '原日期');
  await clean(diag, ctx);
});

test('UI10-2 会话真的过期（jwxt=expired）后在该页走登录表单：会话恢复与登录成功同时到达，也只按原楼宇、原日期重查一次', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos', seed: 'error' });
  await page.evaluate(() => {
    const r = window.__sj.app.rooms, day = r.day.bind(r);
    window.__days = [];
    r.day = (d, b) => { window.__days.push([d, b]); return day(d, b); };
  });
  await page.locator('[data-tab="rooms"]').first().click();
  await page.waitForSelector('.rooms-form');
  await page.getByRole('radio', { name: '前卫南区' }).click();
  await page.getByRole('button', { name: '查询空教室' }).click();
  await page.waitForSelector('.rooms-sum h2');
  await faults(page, { roomsDay: 'session' });
  await page.locator('.rooms-results .row').first().click();
  const day = page.locator('.stack-page.pushed');
  const expired = day.locator('.banner', { hasText: '登录已过期' });
  await expired.waitFor();
  assert.equal(await page.evaluate(() => window.__sj.app.state.get().session.jwxt), 'expired', '前提：教务会话确实是过期状态');
  const first = await page.evaluate(() => window.__days.slice());
  assert.equal(first.length, 1);
  await faults(page, {});
  await expired.getByRole('button', { name: '重新登录' }).click();
  await loginSaved(page);
  await day.locator('.rday').waitFor({ timeout: 3000 });
  await page.waitForTimeout(500);
  assert.equal(await expired.count(), 0, '不再显示登录已过期');
  assert.deepEqual(await page.evaluate(() => window.__days.slice(1)), first, '重查一次，楼宇和日期与原来相同');
  assert.deepEqual(errors, []);
});

// ---------------- R11 UI-1 ----------------
test('R11 通知：刷新遇到会话过期 → 横幅「重新登录」→ 登录成功后不再显示「登录已过期」', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.locator('[data-tab="notices"]').first().click();
  await page.waitForSelector('.nlist, .notices .empty');
  await faults(page, { noticesRefresh: 'session' });
  await page.getByRole('button', { name: '刷新通知' }).click();
  const expired = page.locator('.notices .banner', { hasText: '登录已过期' });
  await expired.waitFor();
  await faults(page, {});
  await expired.getByRole('button', { name: '重新登录' }).click();
  await loginSaved(page);
  await page.waitForTimeout(500);
  assert.equal(await expired.count(), 0, '登录成功后不再显示登录已过期');
  await clean(diag, ctx);
});
