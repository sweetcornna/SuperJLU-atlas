// R13（真实核心 + 内存宿主）：FakeApp 复现不了、要真实核心才有的用户路径。
//   R13-UI1 退出登录后核心切到未登录档案（0 条通知）：切回「通知」不能还显示原账号已打开的正文。
//   R13-UI2 学校通知列表变动（新增、撤下）后「加载更多」不能漏通知、不能提前显示「没有更多了」。矩阵：
//           OA 列表变化（无变化 / 顶部新增 3 条 / 新增 80 条 / 撤下靠前 1 条 / 撤下已读范围末尾 1 条）
//           × 操作（同一次使用里变化后刷新、加载更多到底 / 关 App 期间变化、重开后刷新、加载更多到底）。
//   R13-UI3 手动刷新成功后旧的「通知同步失败」横幅在重开 App、或「加载更多」失败再重试成功后不能回来。
// 宿主 http.request 换成 OA 列表模拟（window.__oa 为当前列表，越新越靠前；每页 15 条；记下请求的页码）。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { relative } from 'node:path';
import { build } from 'esbuild';
import { blankSaved } from '../../../core/src/state.ts';
import { DIST, options } from '../../scripts/build.mjs';
import { launch, startServer, url, VIEW } from './helpers.mjs';

let browser, srv, files;
before(async () => {
  const bundle = await build({ ...options({ core: 'real', dev: true, mock: true }), write: false });
  files = new Map(bundle.outputFiles.map(file => ['/' + relative(DIST, file.path), file.contents]));
  browser = await launch();
  srv = await startServer();
});
after(async () => { await browser?.close(); await srv?.close(); });

const term = '2026-2027-1', student = 'fixture';
const session = { version: 3, owner: student, route: 'direct', direct: { username: student, state: 'ok', cookies: [] } };
const SIZE = 15;
const initialOa = () => Array.from({ length: 200 }, (_, i) => 70200 - i);

/** 打开真实核心页面；active 为要恢复的 core_state.active（模拟重开 App），oa 为学校当前的通知列表。 */
async function open(t, active, oa = initialOa()) {
  const ctx = await browser.newContext(VIEW.desktop);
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
  await page.goto(url(srv.url, { platform: 'macos' }));
  await page.waitForFunction(() => !!window.__sj?.app.state.get().ready);
  await page.evaluate(async ({ active, session, oa, SIZE }) => {
    const { host, app } = window.__sj;
    window.__pages = [];
    window.__oa = oa;
    window.__oaDown = false; // 置 true 时 OA 返回 503（学校系统暂时故障）
    window.__change = kind => {
      const list = window.__oa;
      if (kind === 'top3') list.unshift(80003, 80002, 80001);
      if (kind === 'top80') list.unshift(...Array.from({ length: 80 }, (_, i) => 80080 - i));
      if (kind === 'early') return list.splice(2, 1);
      if (kind === 'tail') return list.splice(149, 1); // 已读范围（前 10 页、150 条）的最后一条
      return [];
    };
    const b64 = s => { const u = new TextEncoder().encode(s); let x = ''; for (const c of u) x += String.fromCharCode(c); return btoa(x); };
    host.http.request = async req => {
      const u = new URL(req.url);
      if (!u.pathname.endsWith('PortalInformation!jldxList.action')) throw Object.assign(new Error('测试只模拟 OA 列表'), { code: 'denied' });
      if (window.__oaDown) return { status: 503, headers: [], url: req.url, body: '' };
      const n = Number(u.searchParams.get('startPage')) || 1;
      window.__pages.push(n);
      const rows = window.__oa.slice((n - 1) * SIZE, n * SIZE).map(id =>
        '<DIV class="li rel"><A class="font14" href="PortalInformation!getInformation.action?id=' + id + '&channelId=179577">通知 ' + id +
        '</A><A class="column" href="#">学生处</A><SPAN class="time">2026-10-20</SPAN></DIV>').join('');
      const pages = Math.ceil(window.__oa.length / SIZE);
      return { status: 200, headers: [['content-type', 'text/html;charset=UTF-8']], url: req.url, body: b64('<html><body><div id="itemContainer">' + rows + '</div><div class="page">共 ' + pages + ' 页</div></body></html>') };
    };
    await host.store.set('core_state', { version: 2, active, inactive: [], auth: { credentials: null, session } });
    await app.init();
  }, { active, session, oa, SIZE });
  return { page, errors };
}
const base = () => ({ ...blankSaved(), account: { username: student }, term, termStarts: { [term]: '2026-09-07' } });
const count = page => page.evaluate(() => Number(/共 (\d+) 条/.exec(document.querySelector('.notices .nlist[role="list"]')?.getAttribute('aria-label') ?? '')?.[1] ?? 0));
const waitCount = (page, n) => page.waitForFunction(n => new RegExp('共 ' + n + ' 条').test(document.querySelector('.notices .nlist[role="list"]')?.getAttribute('aria-label') ?? ''), n);
const noMore = page => page.locator('.notices .nmore', { hasText: '没有更多了' });
async function toNotices(page) {
  await page.locator('.side-item[data-tab="notices"]').click();
  await page.waitForSelector('.notices .page-head');
}
async function refresh(page) {
  const before = await page.evaluate(() => window.__pages.length);
  await page.getByRole('button', { name: '刷新通知' }).click();
  await page.waitForFunction(k => window.__pages.length > k && !document.querySelector('.notices .page-head .spin'), before);
}
async function loadMore(page) {
  await page.evaluate(async () => {
    const sc = document.querySelector('.tabview[data-tab="notices"] .stack-page');
    for (let i = 0; i < 4; i++) { sc.scrollTop = sc.scrollHeight; await new Promise(r => requestAnimationFrame(() => setTimeout(r, 30))); }
  });
  await page.getByRole('button', { name: '加载更多' }).click();
  await page.waitForFunction(() => { const m = document.querySelector('.notices .nmore'); return !!m && !m.querySelector('[aria-busy="true"], .btn-loading, [disabled]'); });
}
const saved = page => page.evaluate(async () => (await window.__sj.host.store.get('core_state')).active);

// ---------------- R13-UI1 ----------------
test('R13-UI1（真实核心）打开通知正文后退出登录 → 切回「通知」：显示「登录后查看校内通知」，不再显示原账号的标题和正文', async t => {
  const id = '70200', url = 'https://oa.jlu.edu.cn/defaultroot/PortalInformation!getInformation.action?id=' + id + '&channelId=179577';
  const notices = [{ id, source: 'oa', title: '原账号的通知标题', dept: '学生处', publishedAt: '2026-10-20', pinned: false, read: false, matched: [], url }];
  const noticeMeta = { details: { [id]: { html: '<p>原账号才能看到的正文</p>', text: '原账号才能看到的正文', images: [], attachments: [], oaVersion: 2 } },
    pins_verified: {}, oaChannelById: { [id]: '179577' }, nextSubscription: 1 };
  const { page, errors } = await open(t, { ...base(), notices, noticeMeta });
  await toNotices(page);
  await page.locator('.notices .nrow-btn').first().click();
  const detail = page.locator('.tabview[data-tab="notices"] .stack-page.pushed .ndetail');
  await detail.locator('h1', { hasText: '原账号的通知标题' }).waitFor();
  await detail.locator('iframe.safehtml').waitFor();
  await page.locator('.side-item[data-tab="more"]').click();
  await page.locator('.account-card .account-row').click(); // 退出登录在「账号」子页
  await page.locator('.stack-page.pushed').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.panel').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.account-card', { hasText: '未登录' }).waitFor();
  assert.equal(await page.evaluate(() => window.__sj.app.state.get().notices.length), 0, '前提：未登录档案里没有通知');
  await page.locator('.side-item[data-tab="notices"]').click();
  await page.locator('.notices .empty', { hasText: '登录后查看校内通知' }).waitFor({ timeout: 3000 });
  const tab = page.locator('.tabview[data-tab="notices"]');
  assert.equal(await tab.locator('.stack-page.pushed').count(), 0, '正文页已关闭');
  assert.equal(await tab.locator('h1', { hasText: '原账号的通知标题' }).count(), 0);
  assert.equal(await tab.locator('iframe.safehtml').count(), 0);
  assert.deepEqual(errors, []);
});

// ---------------- R13-UI2 ----------------
const changes = [['无变化', 'none'], ['顶部新增 3 条', 'top3'], ['新增 80 条', 'top80'], ['撤下靠前 1 条', 'early'], ['撤下已读范围末尾 1 条', 'tail']];
for (const [name, kind] of changes) {
  for (const reopen of [false, true]) {
    test('R13-UI2（真实核心）' + name + ' × ' + (reopen ? '重开 App 后刷新、加载更多到底' : '刷新后加载更多到底') + '：取全 OA、无重复、到底才显示「没有更多了」', async t => {
      let { page, errors } = await open(t, base());
      await toNotices(page);
      await refresh(page);
      await waitCount(page, 75);
      await loadMore(page);
      await waitCount(page, 150);
      const removed = await page.evaluate(k => window.__change(k), kind);
      if (reopen) {
        await page.waitForFunction(async () => (await window.__sj.host.store.get('core_state'))?.active?.notices?.length === 150);
        const oa = await page.evaluate(() => window.__oa);
        assert.deepEqual(errors, []);
        ({ page, errors } = await open(t, await saved(page), oa));
        await toNotices(page);
        assert.equal(await count(page), 150, '重开后显示缓存的 150 条');
      }
      await refresh(page);
      const covered = () => page.evaluate(() => { const have = new Set(window.__sj.app.state.get().notices.map(n => Number(n.id))); return window.__oa.every(id => have.has(id)); });
      for (let k = 0; k < 12 && !(await noMore(page).count()); k++) {
        await loadMore(page);
        if (await noMore(page).count()) assert.ok(await covered(), '显示「没有更多了」时 OA 里的每一条都已取到');
      }
      await noMore(page).waitFor({ timeout: 1000 });
      const { ids, oa } = await page.evaluate(() => ({ ids: window.__sj.app.state.get().notices.map(n => Number(n.id)), oa: window.__oa }));
      assert.equal(new Set(ids).size, ids.length, '列表里没有重复条目');
      const gone = new Set(removed);
      // 学校撤下的通知仍留在本机缓存（既有行为）；除此之外，列表就是 OA 全集
      assert.deepEqual(ids.filter(id => !gone.has(id)).sort(), [...oa].sort(), '最终条目 = OA 全集');
      assert.equal(await count(page), ids.length);
      assert.deepEqual(errors, []);
    });
  }
}

// ---------------- R13-UI3 ----------------
test('R13-UI3（真实核心）通知同步失败 → 横幅「重试」手动刷新成功 → 重开 App：不再显示旧的「通知同步失败」，也不联网', async t => {
  const a = await open(t, base());
  await toNotices(a.page);
  await a.page.evaluate(() => { window.__oaDown = true; });
  assert.equal(await a.page.evaluate(async () => { await window.__sj.app.sync.module('notices'); return window.__sj.app.state.get().sync.notices.status; }), 'error');
  const failed = a.page.locator('.notices .banner', { hasText: '通知同步失败' });
  await failed.waitFor();
  await a.page.evaluate(() => { window.__oaDown = false; });
  await failed.getByRole('button', { name: '重试' }).click();
  await waitCount(a.page, 75);
  await a.page.waitForTimeout(200);
  assert.equal(await a.page.locator('.notices .banner').count(), 0, '手动刷新成功，横幅收起');
  await a.page.waitForFunction(async () => (await window.__sj.host.store.get('core_state'))?.active?.sync?.notices?.status === 'ok');
  const state = await saved(a.page);
  assert.deepEqual(a.errors, []);

  const b = await open(t, state);
  await toNotices(b.page);
  assert.equal(await count(b.page), 75, '重开后显示缓存的 75 条');
  await b.page.waitForTimeout(300);
  assert.equal(await b.page.locator('.notices .banner').count(), 0, '重开后不再显示旧的「通知同步失败」');
  assert.deepEqual(await b.page.evaluate(() => window.__pages), [], '重开期间没有发出 OA 请求');
  assert.deepEqual(b.errors, []);
});

test('R13-UI3（真实核心）通知同步失败 →「重试」成功 →「加载更多」失败后重试成功：旧的「通知同步失败」不会回来', async t => {
  const { page, errors } = await open(t, base());
  await toNotices(page);
  await page.evaluate(() => { window.__oaDown = true; });
  await page.evaluate(() => window.__sj.app.sync.module('notices'));
  const failed = page.locator('.notices .banner', { hasText: '通知同步失败' });
  await failed.waitFor();
  await page.evaluate(() => { window.__oaDown = false; });
  await failed.getByRole('button', { name: '重试' }).click();
  await waitCount(page, 75);
  await page.evaluate(() => { window.__oaDown = true; });
  await loadMore(page);
  const banner = page.locator('.notices .banner');
  await banner.first().waitFor();
  assert.equal(await failed.count(), 0, '加载更多失败不显示成「通知同步失败」');
  await page.evaluate(() => { window.__oaDown = false; });
  await banner.getByRole('button', { name: '重试' }).click();
  await waitCount(page, 150);
  await page.waitForTimeout(300);
  assert.equal(await banner.count(), 0, '加载更多重试成功：没有横幅，旧的「通知同步失败」不会回来');
  assert.equal(await page.evaluate(() => window.__sj.app.state.get().sync.notices.status), 'ok');
  assert.deepEqual(errors, []);
});
