// R12 前端审查（R12-UI2、R12-UI3）按用户操作路径的复现与回归。FakeApp + 内存宿主，不联网。
// R12-UI1（重开 App 后「加载更多」）与 R12-UI4（只有日期的待考）要真实核心的翻页缓存 / 考试数据，见 r12-ui-real.test.mjs。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { relative } from 'node:path';
import { build } from 'esbuild';
import { DIST, options } from '../../scripts/build.mjs';
import { launch, startServer, url } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

/** FakeApp 的开发构建（内存产物，带 window.__sj），用来包一层核心调用、数界面实际发出的请求。 */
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
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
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
async function loginSaved(page) {
  await page.locator('form.login').waitFor();
  await page.locator('#login-user').fill('zhangsan2124');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.locator('#login-code').fill('123456');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.locator('form.login').waitFor({ state: 'detached' });
}
async function toNotices(page) {
  await page.locator('[data-tab="notices"]').first().click();
  await page.waitForSelector('.notices .nlist');
}
/** 全量同步（⌘R，与菜单「同步」同一条路径），等它结束。 */
async function syncAll(page) {
  await page.keyboard.press('Meta+r');
  await page.waitForFunction(() => Object.values(window.__sj.app.state.get().sync).every(s => s.status !== 'running'));
}
const banner = page => page.locator('.notices:not(.ndetail) .banner');

// ---------------- R12-UI2 ----------------
test('R12-UI2 通知正文「登录已过期」→ 正文页「重新登录」→ 登录成功后在本页重读原通知，横幅按这次结果更新', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos' });
  await page.evaluate(() => {
    const n = window.__sj.app.notices, detail = n.detail.bind(n);
    window.__details = [];
    window.__oaExpired = true;
    n.detail = id => { window.__details.push(id); return window.__oaExpired ? Promise.reject(Object.assign(new Error('登录已过期'), { site: 'oa' })) : detail(id); };
  });
  await toNotices(page);
  await page.locator('.notices .nrow-btn').first().click();
  const view = page.locator('.stack-page.pushed .ndetail');
  const expired = view.locator('.banner', { hasText: '登录已过期' });
  await expired.waitFor();
  const first = await page.evaluate(() => window.__details.slice());
  assert.equal(first.length, 1);
  await page.evaluate(() => { window.__oaExpired = false; });
  await expired.getByRole('button', { name: '重新登录' }).click();
  await loginSaved(page);
  await view.locator('.ndetail-body .card-pad:not([aria-busy])').waitFor({ timeout: 3000 }); // 正文读到了
  await page.waitForTimeout(300);
  assert.equal(await expired.count(), 0, '不再显示登录已过期');
  assert.equal(await view.locator('.banner').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__details.slice(1)), first, '在本页按原通知重读一次');
  assert.deepEqual(errors, []);
});

test('R12-UI2 重新登录后正文仍读取失败：横幅换成这次的结果（不再停在「登录已过期」）', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos' });
  await page.evaluate(() => {
    const n = window.__sj.app.notices;
    window.__details = [];
    n.detail = id => { window.__details.push(id); return Promise.reject(window.__details.length === 1 ? Object.assign(new Error('登录已过期'), { site: 'oa' }) : Object.assign(new Error('读取通知正文超时'), { kind: 'timeout' })); };
  });
  await toNotices(page);
  await page.locator('.notices .nrow-btn').first().click();
  const view = page.locator('.stack-page.pushed .ndetail');
  await view.locator('.banner', { hasText: '登录已过期' }).waitFor();
  await view.locator('.banner').getByRole('button', { name: '重新登录' }).click();
  await loginSaved(page);
  await view.locator('.banner', { hasText: '正文没有读取成功' }).waitFor({ timeout: 3000 });
  assert.equal(await view.locator('.banner', { hasText: '登录已过期' }).count(), 0);
  assert.equal(await page.evaluate(() => window.__details.length), 2);
  assert.deepEqual(errors, []);
});

// ---------------- R12-UI3 ----------------
test('R12-UI3 登录后的通知同步失败 → 横幅「重试」手动刷新成功 → 不再显示「通知同步失败」', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos' });
  await toNotices(page);
  await faults(page, { sync: { notices: 'school-down' } });
  await syncAll(page);
  const failed = banner(page).filter({ hasText: '通知同步失败' });
  await failed.waitFor();
  await faults(page, {});
  // 「加载更多」成功只取了后面的页、没刷新列表顶部：同步失败的横幅保留
  const n = await page.locator('.notices .nrow').count();
  await page.getByRole('button', { name: '加载更多' }).click();
  await page.waitForFunction(k => document.querySelectorAll('.notices .nrow').length > k, n);
  assert.equal(await failed.count(), 1, '加载更多成功不盖住同步失败');
  await failed.getByRole('button', { name: '重试' }).click();
  await page.waitForFunction(() => !document.querySelector('.notices .page-head .spin'));
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__sj.app.state.get().sync.notices.status), 'ok', '手动刷新成功改写通知同步记录（R13-UI3：与全量同步同一份）');
  assert.equal(await banner(page).count(), 0, '最近一次（手动刷新）成功，不显示旧的同步失败');
  // 之后全量同步再失败：按最近完成的一次显示
  await faults(page, { sync: { notices: 'school-down' } });
  await syncAll(page);
  await failed.waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
});

test('R12-UI3 手动刷新失败 → 之后全量同步（⌘R）成功 → 不再显示手动刷新的旧失败', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos' });
  await toNotices(page);
  await faults(page, { noticesRefresh: 'fail' });
  await page.getByRole('button', { name: '刷新通知' }).click();
  const stale = banner(page).filter({ hasText: '连不上' });
  await stale.waitFor();
  await faults(page, {});
  await syncAll(page);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__sj.app.state.get().sync.notices.status), 'ok', '前提：全量同步里通知已成功');
  assert.equal(await banner(page).count(), 0, '最近一次（全量同步）成功，不显示手动刷新的旧失败');
  // 之后手动刷新再失败：按最近完成的一次显示
  await faults(page, { noticesRefresh: 'fail' });
  await page.getByRole('button', { name: '刷新通知' }).click();
  await stale.waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
});

// ---------------- R14-UI1 ----------------
test('R14-UI1 「加载更多」失败后全量同步成功：收起翻页失败横幅；翻到底后全量同步：恢复「加载更多」', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos' });
  await toNotices(page);
  await faults(page, { noticesRefresh: 'fail' });
  await page.getByRole('button', { name: '加载更多' }).click();
  await banner(page).first().waitFor();
  await faults(page, {});
  await syncAll(page);
  await page.waitForTimeout(200);
  assert.equal(await banner(page).count(), 0, '全量同步成功后不再显示上次翻页的失败');
  for (let i = 0; i < 12 && !(await page.locator('.notices .note', { hasText: '没有更多了' }).count()); i++) {
    await page.getByRole('button', { name: '加载更多' }).click();
    await page.waitForFunction(() => !document.querySelector('.notices .btn[aria-busy="true"], .notices .btn.loading'));
    await page.waitForTimeout(150);
  }
  await page.locator('.notices .note', { hasText: '没有更多了' }).waitFor();
  await syncAll(page);
  await page.getByRole('button', { name: '加载更多' }).waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
});

// ---------------- R15-UI1 / R15-UI2 ----------------
test('R15-UI1 翻到底后全量同步失败：页尾也恢复「加载更多」（同步可能已读到新页，是否到底由下一次翻页判断）', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos' });
  await toNotices(page);
  for (let i = 0; i < 12 && !(await page.locator('.notices .note', { hasText: '没有更多了' }).count()); i++) {
    await page.getByRole('button', { name: '加载更多' }).click();
    await page.waitForTimeout(250);
  }
  await page.locator('.notices .note', { hasText: '没有更多了' }).waitFor();
  await faults(page, { sync: { notices: 'school-down' } });
  await syncAll(page);
  await page.getByRole('button', { name: '加载更多' }).waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
});

test('R15-UI2 按学院频道筛选后在「频道与订阅」退订该频道：列表回到「全部」', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos' });
  await toNotices(page);
  const all = await page.locator('.notices .nrow').count();
  const chips = page.locator('.nchips .chip');
  await chips.nth(4).click(); // 全部、未读、订阅命中、校内通知、学院频道
  await page.waitForFunction(k => document.querySelectorAll('.notices .nrow').length < k, all);
  await page.evaluate(() => window.__sj.app.settings.set('noticeChannels', ['oa']));
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.nchips .chip[aria-pressed="true"]').innerText(), '全部');
  assert.equal(await page.locator('.notices .nrow').count(), all);
  assert.deepEqual(errors, []);
});
