// R10（真实核心 + 内存宿主）：FakeApp 复现不了、只有真实核心才有的用户路径——
//   UI10-3 旧版备份里改了教室，教务之后更新了这门课的原教室：核心照样应用修改（applied 计入），同时给一条
//   「教务更新了这门课，请核对个人修改」的提示。界面不能把它说成「暂未生效」。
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

test('UI10-3（真实核心）导入旧版改教室的备份、教务已更新原教室：修改生效，标题说「已导入 1 项，有 1 条提示」并列出核心原文，不说「暂未生效」', async t => {
  const { page, errors } = await open(t);
  await page.locator('.side-item[data-tab="more"]').click();
  await page.getByRole('button', { name: /导入课表修改/ }).click();
  // 旧版导出时这门课在「原教室」，备份把它改到「个人安排教室」；现在教务里的原记录已变（place 为空）
  await page.locator('#import-text').fill(JSON.stringify({ version: 1, ops: [
    { id: 'e1', op: 'edit', target: '原课名|2|1-2', base: { weeks: [8, 9], location: '原教室', teacher: '' }, set: { location: '个人安排教室' } },
  ] }));
  await page.getByRole('button', { name: '导入 1 项' }).click();
  const b = page.locator('.panel .banner', { hasText: '请核对个人修改' });
  await b.waitFor();
  const slots = await page.evaluate(() => window.__sj.app.state.get().slots.map(s => [s.name, s.place]));
  assert.deepEqual(slots, [['原课名', '个人安排教室']], '前提：核心已应用这条修改');
  assert.equal((await b.locator('strong').innerText()).trim(), '已导入 1 项，有 1 条提示');
  assert.match(await b.innerText(), /原课名\|2\|1-2：教务更新了这门课，请核对个人修改/, '列出核心原文');
  assert.doesNotMatch(await b.innerText(), /暂未生效|没有导入/);
  assert.deepEqual(errors, []);
});

// core-B6：图形端导出日历时，缺节次时间的课（如第 15–16 节，超出作息表）被静默跳过。导出后要告诉用户哪些课没写进日历。
test('core-B6（真实核心）导出日历：缺上课时间的课不写入，但提示用户课名', async t => {
  const { page, errors } = await open(t);
  await page.evaluate(async () => {
    const { host, app } = window.__sj;
    const cur = await host.store.get('core_state');
    cur.active.schoolSlots.push({ id: 'late', name: '夜间研讨', weekday: 3, periods: [15, 16], weeks: [8], teacher: '', place: '', color: 'c1', source: 'school' });
    await host.store.set('core_state', cur);
    await app.init();
    window.__saved = [];
    host.file.save = async f => { window.__saved.push(f); return 'saved'; };
  });
  await page.locator('.side-item[data-tab="more"]').click();
  await page.getByRole('button', { name: /导出到日历/ }).click();
  await page.waitForFunction(() => window.__saved.length === 1);
  const ics = Buffer.from(await page.evaluate(() => window.__saved[0].data), 'base64').toString('utf8');
  assert.match(ics, /SUMMARY:原课名/);
  assert.doesNotMatch(ics, /夜间研讨/);
  await page.locator('.toast', { hasText: '夜间研讨' }).waitFor({ timeout: 3000 });
  assert.match(await page.locator('.toast', { hasText: '夜间研讨' }).innerText(), /没有上课时间.*未写入日历/);
  assert.deepEqual(errors, []);
});
