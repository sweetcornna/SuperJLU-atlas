// R9（真实核心 + 内存宿主）：FakeApp 复现不了、只有真实核心才有的两条用户路径——
//   UI9-1 退出登录后核心切到未登录档案：旧「撤销」若还能点，撤掉的是未登录档案里最近的一笔修改（自己添加的课）；
//   UI9-3 同步途中退出登录：核心把旧任务的整批结果标成 stale，不能提示「同步完成」。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { relative } from 'node:path';
import { build } from 'esbuild';
import { blankSaved } from '../../../core/src/state.ts';
import { DIST, options } from '../../scripts/build.mjs';
import { launch, startServer, url } from './helpers.mjs';

let browser, srv, files;
before(async () => {
  const bundle = await build({ ...options({ core: 'real', dev: true, mock: true }), write: false });
  files = new Map(bundle.outputFiles.map(file => ['/' + relative(DIST, file.path), file.contents]));
  browser = await launch();
  srv = await startServer();
});
after(async () => { await browser?.close(); await srv?.close(); });

const term = '2026-2027-1', student = 'fixture';
async function open(t, inactive = []) {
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
  await page.goto(url(srv.url));
  await page.waitForFunction(() => !!window.__sj?.app.state.get().ready);
  const active = { ...blankSaved(), account: { username: student }, term, termStarts: { [term]: '2026-09-07' },
    schoolSlots: [{ id: 'course', name: '原课名', weekday: 2, periods: [1, 2], weeks: [8, 9], teacher: '', place: '', color: 'c0', source: 'school' }] };
  await page.evaluate(async ({ active, inactive, student }) => {
    const { host, app } = window.__sj;
    await host.store.set('core_state', { version: 2, active, inactive, auth: { credentials: null, session: {
      version: 3, owner: student, route: 'direct', direct: { username: student, state: 'ok', cookies: [] },
    } } });
    await app.init();
  }, { active, inactive, student });
  return { page, errors };
}
const live = page => page.locator('.toast:not(.leaving)');
async function logout(page) {
  await page.locator('.side-item[data-tab="more"]').click();
  await page.locator('.account-card .account-row').click(); // 退出登录在「账号」子页
  await page.locator('.stack-page.pushed').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.panel').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.account-card', { hasText: '未登录' }).waitFor();
}

test('UI9-1（真实核心）账号档案里「本周不上」后退出登录：旧撤销提示收起；切换那一刻点撤销也不会撤掉未登录档案里自己添加的课', async t => {
  // 未登录档案：之前未登录时手动添加过一门课（核心留着这一笔的撤销记录）
  const guest = { ...blankSaved(), term, termStarts: { [term]: '2026-09-07' },
    overlay: { version: 2, terms: { [term]: [{ id: 'g1', op: 'add', course: { name: '自加课', teacher: '', location: '图书馆', weekday: 3, start: 3, end: 4, weeks: [8, 9] } }] } },
    overlayUndo: { term, before: { version: 2, terms: {} } } };
  const { page, errors } = await open(t, [[null, guest]]);
  await page.locator('.course', { hasText: '原课名' }).first().click();
  await page.getByRole('button', { name: '本周不上' }).click();
  await live(page).filter({ hasText: '「原课名」已标记为不上' }).waitFor();
  // 核心切到未登录档案的同一时刻（界面还没重画）点旧提示上的「撤销」
  await page.evaluate(() => {
    window.__clicked = 0;
    const stop = window.__sj.app.state.subscribe(s => {
      if (s.account) return;
      stop();
      const b = document.querySelector('.toast .toast-action');
      if (b) { window.__clicked++; b.click(); }
    });
  });
  await logout(page);
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.__clicked), 1, '前提：切换时旧提示的撤销按钮还在 DOM 里，并被点了');
  assert.equal(await live(page).filter({ hasText: '已标记为不上' }).count(), 0, '旧撤销提示已收起');
  const slots = await page.evaluate(() => window.__sj.app.state.get().slots.map(s => s.name));
  assert.deepEqual(slots, ['自加课'], '未登录档案里自己添加的课还在');
  assert.deepEqual(errors, []);
});

test('UI9-2（真实核心）导入当前学期的备份：written 缺省（核心尚未返回）时退回 applied，照常提示并可撤销', async t => {
  const { page, errors } = await open(t);
  await page.locator('.side-item[data-tab="more"]').click();
  await page.getByRole('button', { name: /导入课表修改/ }).click();
  await page.locator('#import-text').fill(JSON.stringify({ version: 2, terms: { [term]: [{ id: 'a1', op: 'add', course: { name: '讨论课', teacher: '', location: '图书馆', weekday: 4, start: 3, end: 4, weeks: [8] } }] } }));
  await page.getByRole('button', { name: '导入 1 项' }).click();
  const toast = live(page).filter({ hasText: /^已导入 1 项/ });
  await toast.waitFor();
  const r = await page.evaluate(() => window.__sj.app.state.get().slots.map(s => s.name));
  assert.ok(r.includes('讨论课'), '已写入');
  await toast.getByRole('button', { name: '撤销' }).click();
  await live(page).filter({ hasText: '已撤销这次导入' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__sj.app.state.get().slots.map(s => s.name)), ['原课名']);
  assert.deepEqual(errors, []);
});

test('UI9-3（真实核心）同步中途退出登录：核心返回整批 stale，不提示「同步完成」，旧同步提示收起', async t => {
  const { page, errors } = await open(t);
  // 宿主请求挂起，直到退出登录之后才放行（模拟网络慢）
  await page.evaluate(() => {
    const { host } = window.__sj, orig = host.http.request.bind(host.http);
    window.__held = []; window.__hold = true;
    host.http.request = req => window.__hold ? new Promise((res, rej) => window.__held.push(() => orig(req).then(res, rej))) : orig(req);
    window.__seen = [];
    new MutationObserver(() => { for (const el of document.querySelectorAll('.toast')) window.__seen.push(el.textContent); }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.locator('.side-sync-btn').click();
  await live(page).filter({ hasText: '正在同步' }).waitFor();
  await page.waitForFunction(() => window.__held.length > 0);
  await page.evaluate(() => { window.__hold = false; });
  await logout(page);
  assert.equal(await live(page).filter({ hasText: '正在同步' }).count(), 0, '旧同步提示已收起');
  await page.evaluate(() => { for (const f of window.__held.splice(0)) f(); });
  await page.waitForFunction(() => !Object.values(window.__sj.app.state.get().sync).some(s => s.status === 'running'));
  await page.waitForTimeout(500);
  assert.deepEqual((await page.evaluate(() => window.__seen)).filter(s => /同步完成/.test(s)), [], '没有提示同步完成');
  assert.deepEqual(errors, []);
});
