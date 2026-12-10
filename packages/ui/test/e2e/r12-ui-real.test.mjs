// R12（真实核心 + 内存宿主）：FakeApp 复现不了、要真实核心才有的用户路径。
//   R12-UI1 重开 App 后通知「加载更多」：核心的翻页位置以前只在内存里，重开后从第 1 页重读、界面按"条数没增加"显示「没有更多了」。
//           这里用宿主 http.request 模拟 OA（200 条、每页 15 条、共 14 页），先加载到 150 条，再在新页面里用存下的状态重开。
//   R12-UI3 通知横幅按手动刷新与通知同步里最近完成的一次显示（真实核心的同步状态经 trackSync/visibleSync 发布，FakeApp 是自己置 running）。
//   R12-UI4 只公布了日期、没公布时段的未来考试要计入待考（考试页页头、手机「更多」的考试角标），仍标「时间待定」、不给导出日历。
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
const TOTAL = 200, SIZE = 15, PAGES = Math.ceil(TOTAL / SIZE);
const oaId = i => String(70000 + TOTAL - i); // 第 i 条（0 起，越新越靠前）

/** 打开真实核心页面；saved 为要恢复的 core_state.active（模拟重开 App）。宿主的 http.request 换成 OA 模拟（记下请求的页码）。 */
async function open(t, active, view = VIEW.desktop) {
  const ctx = await browser.newContext(view);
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
  await page.goto(url(srv.url, { platform: view === VIEW.desktop ? 'macos' : 'ios' }));
  await page.waitForFunction(() => !!window.__sj?.app.state.get().ready);
  await page.evaluate(async ({ active, session, TOTAL, SIZE, PAGES }) => {
    const { host, app } = window.__sj;
    window.__pages = [];
    window.__oaDown = false; // 置 true 时 OA 返回 503（学校系统暂时故障）
    const b64 = s => { const u = new TextEncoder().encode(s); let x = ''; for (const c of u) x += String.fromCharCode(c); return btoa(x); };
    host.http.request = async req => {
      const u = new URL(req.url);
      if (!u.pathname.endsWith('PortalInformation!jldxList.action')) throw Object.assign(new Error('测试只模拟 OA 列表'), { code: 'denied' });
      if (window.__oaDown) return { status: 503, headers: [], url: req.url, body: '' };
      const n = Number(u.searchParams.get('startPage')) || 1;
      window.__pages.push(n);
      let rows = '';
      for (let i = (n - 1) * SIZE; i < Math.min(TOTAL, n * SIZE); i++) {
        rows += `<DIV class="li rel"><A class="font14" href="PortalInformation!getInformation.action?id=${70000 + TOTAL - i}&channelId=179577">通知 ${i}</A><A class="column" href="#">学生处</A><SPAN class="time">2026-10-20</SPAN></DIV>`;
      }
      return { status: 200, headers: [['content-type', 'text/html;charset=UTF-8']], url: req.url, body: b64(`<html><body><div id="itemContainer">${rows}</div><div class="page">共 ${PAGES} 页</div></body></html>`) };
    };
    await host.store.set('core_state', { version: 2, active, inactive: [], auth: { credentials: null, session } });
    await app.init();
  }, { active, session, TOTAL, SIZE, PAGES });
  return { page, errors };
}
const base = () => ({ ...blankSaved(), account: { username: student }, term, termStarts: { [term]: '2026-09-07' } });
const listCount = page => page.locator('.notices .nlist[role="list"]').getAttribute('aria-label').then(s => Number(/共 (\d+) 条/.exec(s ?? '')?.[1] ?? 0));
async function toNotices(page) {
  await page.locator('.side-item[data-tab="notices"]').click();
  await page.waitForSelector('.notices .page-head');
}
async function loadMore(page) {
  await page.evaluate(async () => {
    const sc = document.querySelector('.tabview[data-tab="notices"] .stack-page');
    for (let i = 0; i < 4; i++) { sc.scrollTop = sc.scrollHeight; await new Promise(r => requestAnimationFrame(() => setTimeout(r, 30))); }
  });
  await page.getByRole('button', { name: '加载更多' }).click();
  // 等这次加载结束：按钮不再忙，或已显示「没有更多了」
  await page.waitForFunction(() => { const m = document.querySelector('.notices .nmore'); return !!m && !m.querySelector('[aria-busy="true"], .btn-loading, [disabled]'); });
}

test('R12-UI1（真实核心）加载到 150 条后重开 App，再点「加载更多」从第 11 页接着取到 200 条，到底才显示「没有更多了」', async t => {
  const a = await open(t, base());
  await toNotices(a.page);
  await a.page.getByRole('button', { name: '刷新通知' }).click();
  await a.page.waitForFunction(() => /共 75 条/.test(document.querySelector('.notices .nlist[role="list"]')?.getAttribute('aria-label') ?? ''));
  await loadMore(a.page);
  await a.page.waitForFunction(() => /共 150 条/.test(document.querySelector('.notices .nlist[role="list"]')?.getAttribute('aria-label') ?? ''));
  assert.deepEqual(await a.page.evaluate(() => window.__pages), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(await a.page.locator('.nmore', { hasText: '没有更多了' }).count(), 0);
  // 等状态落盘，再拿存下的状态「重开 App」
  await a.page.waitForFunction(async () => (await window.__sj.host.store.get('core_state'))?.active?.notices?.length === 150);
  const saved = await a.page.evaluate(async () => (await window.__sj.host.store.get('core_state')).active);
  assert.deepEqual(a.errors, []);

  const b = await open(t, saved);
  await toNotices(b.page);
  assert.equal(await listCount(b.page), 150, '重开后显示缓存的 150 条');
  await loadMore(b.page);
  assert.equal(await listCount(b.page), TOTAL, '继续取到第 151–200 条');
  assert.deepEqual(await b.page.evaluate(() => window.__pages), [11, 12, 13, 14], '从已缓存的页之后接着翻');
  await b.page.locator('.nmore', { hasText: '没有更多了' }).waitFor({ timeout: 3000 });
  assert.deepEqual(b.errors, []);
});

test('R12-UI1（真实核心）旧版缓存没有翻页位置：这次没取到新通知但来源还有下一页，按钮保留，继续点能取完', async t => {
  const notices = Array.from({ length: 150 }, (_, i) => ({ id: oaId(i), source: 'oa', title: '通知 ' + i, dept: '学生处', publishedAt: '2026-10-20',
    pinned: false, read: false, matched: [], url: `https://oa.jlu.edu.cn/defaultroot/PortalInformation!getInformation.action?id=${oaId(i)}&channelId=179577` }));
  const { page, errors } = await open(t, { ...base(), notices });
  await toNotices(page);
  assert.equal(await listCount(page), 150);
  await loadMore(page);
  assert.equal(await page.locator('.nmore', { hasText: '没有更多了' }).count(), 0, '来源还有下一页时不说「没有更多了」');
  assert.equal(await page.getByRole('button', { name: '加载更多' }).count(), 1, '「加载更多」保留');
  for (let k = 0; k < 4 && (await listCount(page)) < TOTAL; k++) await loadMore(page);
  assert.equal(await listCount(page), TOTAL);
  await page.locator('.nmore', { hasText: '没有更多了' }).waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
});

test('R12-UI3（真实核心）手动刷新失败 → 通知同步成功收起旧失败；通知同步失败 → 横幅「重试」手动刷新成功收起「通知同步失败」', async t => {
  const { page, errors } = await open(t, base());
  await toNotices(page);
  const banner = page.locator('.notices .banner');
  const syncNotices = () => page.evaluate(async () => { await window.__sj.app.sync.module('notices'); return window.__sj.app.state.get().sync.notices.status; });
  // ① 手动刷新失败 → 通知同步成功
  await page.evaluate(() => { window.__oaDown = true; });
  await page.getByRole('button', { name: '刷新通知' }).click();
  await banner.first().waitFor();
  // R13-UI3 起手动刷新与通知同步共用一份按档案保存的结果（sync.notices），失败横幅同为「通知同步失败」
  assert.equal(await page.evaluate(() => window.__sj.app.state.get().sync.notices.status), 'error', '前提：手动刷新的失败已记下');
  await page.evaluate(() => { window.__oaDown = false; });
  assert.equal(await syncNotices(), 'ok');
  await page.waitForTimeout(200);
  assert.equal(await banner.count(), 0, '通知同步后完成且成功：不再显示手动刷新的旧失败');
  // ② 通知同步失败 → 横幅「重试」（手动刷新）成功
  await page.evaluate(() => { window.__oaDown = true; });
  assert.equal(await syncNotices(), 'error');
  const failed = banner.filter({ hasText: '通知同步失败' });
  await failed.waitFor();
  await page.evaluate(() => { window.__oaDown = false; });
  await failed.getByRole('button', { name: '重试' }).click();
  await page.waitForFunction(() => /共 75 条/.test(document.querySelector('.notices .nlist[role="list"]')?.getAttribute('aria-label') ?? ''));
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__sj.app.state.get().sync.notices.status), 'ok', '手动刷新成功改写了通知同步记录（R13-UI3）');
  assert.equal(await banner.count(), 0, '手动刷新后完成且成功：不再显示「通知同步失败」');
  assert.deepEqual(errors, []);
});

const tbdExam = { id: 'KSRW-tbd', name: '线性代数', date: '2026-11-10', start: null, end: null, place: '待定', kind: '期末考试', term, status: 'unscheduled' };
const pastTbd = { id: 'KSRW-old', name: '大学英语', date: '2026-10-20', start: null, end: null, place: '待定', kind: '期中考试', term, status: 'unscheduled' };

test('R12-UI4（真实核心）只公布了日期的未来考试：考试页页头计入待考，行内仍是「时间待定」，不给加入日历', async t => {
  const { page, errors } = await open(t, { ...base(), exams: [tbdExam, pastTbd] });
  await page.evaluate(() => { window.__sj.host.file.save = async () => 'saved'; }); // 有 file-save 能力时才会出现导出按钮
  await page.locator('.side-item[data-tab="exams"]').click();
  await page.waitForSelector('.page.exams .exam');
  const head = await page.locator('.page.exams .page-head').innerText();
  assert.doesNotMatch(head, /没有待考的考试/);
  assert.match(head, /1 场待考/, '11 月 10 日的考试算待考；10 月 20 日（已过）的不算');
  // 页首“下一场”只写日期，不编倒计时，也不给加入日历
  const next = page.locator('.page.exams .exam-next');
  assert.match(await next.innerText(), /线性代数/);
  assert.match(await next.innerText(), /11月10日 周二\s*时间待定/, '「下一场」不编倒计时');
  assert.doesNotMatch(await next.innerText(), /天后|小时后|分钟后/);
  assert.equal(await page.getByRole('button', { name: /加入日历/ }).count(), 0, '时段公布前不给导出');
  assert.equal(await page.getByRole('button', { name: '更多考试操作' }).count(), 0, '没有可导出的考试，页头不放空菜单');
  assert.deepEqual(errors, []);
});

test('R12-UI4（真实核心）手机「更多」的考试行显示待考数 1（只有日期的未来考试）', async t => {
  const { page, errors } = await open(t, { ...base(), exams: [tbdExam, pastTbd] }, VIEW.iphone);
  await page.locator('button[data-tab="more"]').first().click();
  const row = page.locator('.page.more .row', { hasText: '考试' }).first();
  await row.waitFor();
  const value = row.locator('.row-value');
  assert.equal(await value.count() ? (await value.innerText()).trim() : '', '1');
  assert.deepEqual(errors, []);
});
