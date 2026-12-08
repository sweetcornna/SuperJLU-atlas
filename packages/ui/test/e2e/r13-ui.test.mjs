// R13 前端审查（R13-UI1、R13-UI3）按用户操作路径的复现与回归。FakeApp + 内存宿主，不联网。
// 真实核心才有的路径（退出登录后档案里没有通知、R13-UI2 学校列表变动后翻页、重开 App 后的横幅）见 r13-ui-real.test.mjs。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { relative } from 'node:path';
import { build } from 'esbuild';
import { DIST, options } from '../../scripts/build.mjs';
import { launch, startServer, url } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

/** FakeApp 的开发构建（内存产物，带 window.__sj），用来包一层核心调用。 */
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
const tab = (page, id) => page.locator('.side-item[data-tab="' + id + '"]').click();
const view = (page, id) => page.locator('.tabview[data-tab="' + id + '"]');
async function toNotices(page) {
  await tab(page, 'notices');
  await page.waitForSelector('.notices .nlist');
}
/** 打开第一条通知，等正文显示，返回标题。 */
async function openFirst(page) {
  await page.locator('.notices .nrow-btn').first().click();
  const detail = view(page, 'notices').locator('.stack-page.pushed .ndetail');
  await detail.locator('.ndetail-body .card-pad:not([aria-busy])').waitFor();
  return (await detail.locator('h1').innerText()).trim();
}
async function logout(page) {
  await tab(page, 'more');
  await page.locator('.account-card').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.panel').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.account-card', { hasText: '未登录' }).waitFor();
}
/** 回到「通知」后：正文页已关闭（子页栈为空），原通知的标题与正文都不在页面上。 */
async function assertClosed(page, title, switchTab = true) {
  if (switchTab) await tab(page, 'notices'); // 已在「通知」时再点 tab 会回到根页，这里不点
  await page.waitForTimeout(300);
  const notices = view(page, 'notices');
  assert.equal(await notices.locator('.stack-page.pushed').count(), 0, '原档案的正文页已关闭');
  assert.equal(await notices.locator('.ndetail').count(), 0);
  assert.equal(await notices.locator('h1', { hasText: title }).count(), 0, '不再显示原通知的标题');
  assert.equal(await notices.locator('iframe.safehtml, .ntext').count(), 0, '不再显示原通知的正文');
}

// ---------------- R13-UI3 ----------------
const banner = page => page.locator('.notices:not(.ndetail) .banner');
async function syncAll(page) {
  await page.keyboard.press('Meta+r');
  await page.waitForFunction(() => Object.values(window.__sj.app.state.get().sync).every(s => s.status !== 'running'));
}
async function loadMore(page) {
  const n = await page.locator('.notices .nrow').count();
  await page.evaluate(async () => {
    const sc = document.querySelector('.tabview[data-tab="notices"] .stack-page');
    for (let i = 0; i < 4; i++) { sc.scrollTop = sc.scrollHeight; await new Promise(r => requestAnimationFrame(() => setTimeout(r, 30))); }
  });
  await page.getByRole('button', { name: '加载更多' }).click();
  return n;
}

test('R13-UI3 通知同步失败 →「重试」手动刷新成功 →「加载更多」失败后重试成功：不再出现旧的「通知同步失败」', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos' });
  await toNotices(page);
  await faults(page, { sync: { notices: 'school-down' } });
  await syncAll(page);
  const failed = banner(page).filter({ hasText: '通知同步失败' });
  await failed.waitFor();
  await faults(page, {});
  await failed.getByRole('button', { name: '重试' }).click();
  await page.waitForFunction(() => !document.querySelector('.notices .page-head .spin'));
  await page.waitForTimeout(300);
  assert.equal(await banner(page).count(), 0, '手动刷新成功：横幅收起');
  // 「加载更多」失败：单独的横幅，不是「通知同步失败」
  await faults(page, { noticesRefresh: 'fail' });
  await loadMore(page);
  const more = banner(page).filter({ hasText: '连不上' });
  await more.waitFor();
  assert.equal(await failed.count(), 0, '加载更多失败不显示成「通知同步失败」');
  await faults(page, {});
  const n = await page.locator('.notices .nrow').count();
  await more.getByRole('button', { name: '重试' }).click();
  await page.waitForFunction(k => document.querySelectorAll('.notices .nrow').length > k, n);
  await page.waitForTimeout(300);
  assert.equal(await banner(page).count(), 0, '重试成功后没有任何横幅，旧的「通知同步失败」不会回来');
  assert.equal(await page.evaluate(() => window.__sj.app.state.get().sync.notices.status), 'ok', '手动刷新的结果写进通知同步状态，加载更多不改它');
  assert.deepEqual(errors, []);
});

test('R13-UI3 手动刷新失败后「加载更多」失败再重试成功：刷新失败的横幅仍在（翻页结果不覆盖刷新结果）', async t => {
  const { page, errors } = await openDev(t, { platform: 'macos' });
  await toNotices(page);
  await faults(page, { noticesRefresh: 'fail' });
  await page.getByRole('button', { name: '刷新通知' }).click();
  await banner(page).filter({ hasText: '连不上' }).first().waitFor();
  await loadMore(page);
  await page.waitForFunction(() => !document.querySelector('.notices .nmore [aria-busy="true"], .notices .nmore .btn-loading'));
  await page.waitForTimeout(300);
  await faults(page, {});
  // 加载更多的横幅排在刷新横幅之后：点最后一条横幅的「重试」（重试加载更多）
  const n = await page.locator('.notices .nrow').count();
  await banner(page).last().getByRole('button', { name: '重试' }).click();
  await page.waitForFunction(k => document.querySelectorAll('.notices .nrow').length > k, n);
  await page.waitForTimeout(300);
  assert.equal(await banner(page).count(), 1, '刷新失败的横幅仍在，加载更多自己的失败已收起');
  assert.match(await banner(page).innerText(), /通知同步失败[\s\S]*连不上/);
  assert.equal(await page.evaluate(() => window.__sj.app.state.get().sync.notices.status), 'error', '手动刷新失败写进通知同步状态');
  assert.doesNotMatch(await page.locator('.notices .page-head').innerText(), /更新于/, '刷新失败时页头不把失败时刻说成「更新于」');
  assert.deepEqual(errors, []);
});
