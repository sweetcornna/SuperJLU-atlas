import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { relative } from 'node:path';
import { build } from 'esbuild';
import { blankSaved } from '../../../core/src/state.ts';
import { DIST, options } from '../../scripts/build.mjs';
import { launch, NOW, startServer, url } from './helpers.mjs';

let browser, srv, files;
before(async () => {
  const bundle = await build({ ...options({ core: 'real', dev: true, mock: true }), write: false });
  files = new Map(bundle.outputFiles.map(file => ['/' + relative(DIST, file.path), file.contents]));
  browser = await launch();
  srv = await startServer();
});
after(async () => { await browser?.close(); await srv?.close(); });

async function open(t, earlierWeeks = []) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  await page.route('**/*', route => {
    const request = new URL(route.request().url());
    if (request.origin !== new URL(srv.url).origin) return route.abort();
    const body = files.get(request.pathname);
    return body ? route.fulfill({ body: Buffer.from(body), contentType: request.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' }) : route.continue();
  });
  await page.goto(url(srv.url));
  await page.waitForFunction(() => !!window.__sj?.app.state.get().ready);
  const term = '2026-2027-1', student = 'fixture';
  const active = { ...blankSaved(), account: { username: student }, term, termStarts: { [term]: '2026-09-07' },
    schoolSlots: [{ id: 'course', name: '原课名', weekday: 2, periods: [1, 2], weeks: [8, 9], teacher: '', place: '', color: 'c0', source: 'school' }] };
  if (earlierWeeks.length) active.schoolSlots.unshift({ ...active.schoolSlots[0], weeks: earlierWeeks });
  await page.evaluate(async ({ active, student, at }) => {
    const { host, app } = window.__sj;
    await host.store.set('rooms_meta', { route: 'direct', at, protocol: { action: '', fields: [], dicts: {} }, data: {
      campuses: [{ id: '01', name: '前卫南区' }], buildings: [{ id: 'A', name: '测试楼', campusId: '01' }], types: [],
    } });
    await host.store.set('core_state', { version: 2, active, inactive: [], auth: { credentials: null, session: {
      version: 3, owner: student, route: 'direct', direct: { username: student, state: 'ok', cookies: [] },
    } } });
    await app.init();
  }, { active, student, at: Date.parse(NOW) });
  return page;
}

test('R12-1 同教室分段课点开第 8 周，所有周修改只作用于第 8–9 周', async t => {
  const page = await open(t, [7]);
  await page.locator('.course', { hasText: '原课名' }).click();
  assert.equal(await page.locator('.course-detail').getByText('第8-9周', { exact: true }).count(), 1);
  await page.getByRole('button', { name: '修改', exact: true }).click();
  await page.getByLabel('课程名').fill('后半段课程');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.course', { hasText: '后半段课程' }).waitFor();
  assert.deepEqual(await page.evaluate(() => [7, 8, 9].map(week => window.__sj.app.schedule.week(week)[0]?.name)),
    ['原课名', '后半段课程', '后半段课程']);
});

test('L7-2 收藏开关向真实核心提交单个楼宇', async t => {
  const page = await open(t);
  await page.evaluate(() => {
    const { rooms } = window.__sj.app;
    const save = rooms.setFavorite;
    window.__favorites = [];
    rooms.setFavorite = (...args) => { window.__favorites.push(args); return save(...args); };
  });
  await page.locator('[data-tab="rooms"]').first().click();
  await page.getByRole('button', { name: '收藏楼宇' }).click();
  await page.getByRole('switch', { name: '收藏 测试楼' }).click();
  assert.deepEqual(await page.evaluate(() => window.__favorites), [['A', true]]);
  await page.waitForFunction(() => window.__sj.app.state.get().prefs.roomFavorites.includes('A'));
});

test('L7-3 仅本周修改只写一次，点一次撤销恢复原课', async t => {
  const page = await open(t);
  await page.locator('.course', { hasText: '原课名' }).click();
  await page.getByRole('button', { name: '修改', exact: true }).click();
  await page.getByText('只改第 8 周', { exact: true }).click();
  await page.getByLabel('课程名').fill('本周新课名');
  const writes = () => page.evaluate(() => window.__mockHost.calls.filter(c => c.op === 'store.set' && c.args[0] === 'core_state').length);
  const start = await writes();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.course', { hasText: '本周新课名' }).waitFor();
  await page.getByRole('button', { name: '撤销', exact: true }).waitFor();
  assert.equal(await writes() - start, 1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await page.locator('.course', { hasText: '原课名' }).waitFor();
  assert.equal(await writes() - start, 2);
});
