// R8（真实核心 + 内存宿主）：FakeApp 复现不了、只有真实核心才有的三条用户路径——
//   UI8-3 教务成绩的 category 是课程类别（理论课 / 实验课），「只选必修」要按课程性质；
//   C8-6 上课提醒为「关」时两个导出入口都不能带核心默认的 15 分钟闹钟；
//   UI8-4 同步时所有模块都失败（mock 宿主不联网），不能提示「同步完成」、不能把失败时刻当同步时间。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { relative } from 'node:path';
import { build } from 'esbuild';
import { blankSaved } from '../../../core/src/state.ts';
import { makeGrades } from '../../../core/src/grades/index.ts';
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

async function open(t, extra = {}) {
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
  const term = '2026-2027-1', student = 'fixture';
  const active = { ...blankSaved(), account: { username: student }, term, termStarts: { [term]: '2026-09-07' },
    schoolSlots: [{ id: 'course', name: '原课名', weekday: 2, periods: [1, 2], weeks: [8, 9], teacher: '', place: '', color: 'c0', source: 'school' }], ...extra };
  await page.evaluate(async ({ active, student }) => {
    const { host, app } = window.__sj;
    await host.store.set('core_state', { version: 2, active, inactive: [], auth: { credentials: null, session: {
      version: 3, owner: student, route: 'direct', direct: { username: student, state: 'ok', cookies: [] },
    } } });
    await app.init();
    // 文件保存：记下内容（mock 宿主只记文件名）
    window.__saved = [];
    host.file.save = async f => { window.__saved.push(f); return 'saved'; };
  }, { active, student });
  return { page, errors };
}
const saved = page => page.evaluate(() => window.__saved.map(f => f.data)).then(list => list.map(b => Buffer.from(b, 'base64').toString('utf8')));

test('C8-6（真实核心）上课提醒为「关」：更多页与课表菜单导出的日历都不带闹钟；改成提前 5 分钟后是 -PT5M', async t => {
  const { page, errors } = await open(t);
  await page.locator('.side-item[data-tab="more"]').click();
  assert.match(await page.locator('#more-reminder').innerText(), /关/);
  await page.getByRole('button', { name: /导出到日历（iCal）/ }).click();
  await page.waitForFunction(() => window.__saved.length === 1);
  await page.locator('.side-item[data-tab="schedule"]').click();
  await page.getByRole('button', { name: '更多课表操作' }).click();
  await page.getByRole('menuitem', { name: '导出到日历（.ics）' }).click();
  await page.waitForFunction(() => window.__saved.length === 2);
  for (const [i, ics] of (await saved(page)).entries()) {
    assert.match(ics, /BEGIN:VEVENT/, '导出了课程');
    assert.doesNotMatch(ics, /VALARM|TRIGGER/, ['更多页', '课表菜单'][i] + '导出：提醒关闭时不带闹钟');
  }
  await page.locator('.side-item[data-tab="more"]').click();
  await page.locator('#more-reminder').click();
  await page.getByRole('menuitemradio', { name: '提前 5 分钟' }).click();
  await page.waitForFunction(() => document.querySelector('#more-reminder')?.textContent.includes('提前 5 分钟'));
  await page.getByRole('button', { name: /导出到日历（iCal）/ }).click();
  await page.waitForFunction(() => window.__saved.length === 3);
  const ics = (await saved(page))[2];
  assert.match(ics, /TRIGGER:-PT5M/);
  assert.doesNotMatch(ics, /TRIGGER:-PT15M/);
  assert.deepEqual(errors, []);
});

test('UI8-3（真实核心）教务成绩：新建自定义方案后「只选必修」按课程性质勾选', async t => {
  // 与 core/jwxt/rows.ts 一致：nature 来自 KCXZ，category 来自 KCLB（理论课 / 实验课）
  const schoolGrades = makeGrades([
    { term: '2026-2027-1', name: '高等数学', credit: 5, scoreText: '90', nature: '必修', category: '理论课' },
    { term: '2026-2027-1', name: '大学物理实验', credit: 1, scoreText: '85', nature: '必修', category: '实验课' },
    { term: '2026-2027-1', name: '电影鉴赏', credit: 2, scoreText: '88', nature: '选修', category: '理论课' },
    { term: '2026-2027-1', name: '数据库实践', credit: 1, scoreText: '78', nature: '限选', category: '实验课' },
  ]);
  const { page, errors } = await open(t, { schoolGrades });
  await page.locator('.side-item[data-tab="grades"]').click();
  await page.locator('.gr-scope').click();
  await page.locator('.gr-scope-sheet').getByRole('button', { name: '新建自定义方案…' }).click();
  const bar = page.locator('.gr-editbar');
  await bar.getByRole('button', { name: '只选必修' }).click();
  assert.match(await bar.locator('.gr-editbar-n').innerText(), /已勾选 2 \/ 4 门/);
  const checks = await page.locator('.gr-row.editing').evaluateAll(rows => rows.map(r => [r.querySelector('.gr-title').textContent, r.querySelector('.gr-check').checked]));
  assert.deepEqual(checks.sort(), [['大学物理实验', true], ['数据库实践', false], ['电影鉴赏', false], ['高等数学', true]]);
  assert.match(await page.locator('.gr-stat.big dd').innerText(), /^\d\.\d{3}/, '预览有结果');
  assert.deepEqual(errors, []);
});

test('UI8-4（真实核心）同步时所有模块都失败：提示同步失败，侧栏不把失败时刻当成「已同步」', async t => {
  const { page, errors } = await open(t);
  const label = page.locator('.side-sync-btn .side-label');
  assert.equal(await label.innerText(), '尚未同步');
  await page.locator('.side-sync-btn').click();
  await page.locator('.toast:not(.leaving)', { hasText: /^同步失败/ }).waitFor({ timeout: 10_000 });
  await page.waitForFunction(() => !document.querySelector('.side-sync-btn')?.disabled);
  const states = await page.evaluate(() => Object.values(window.__sj.app.state.get().sync).map(s => s.status));
  assert.ok(states.every(s => s === 'error'), '前提：真实核心各模块都是 error：' + states.join());
  assert.equal(await page.locator('.toast', { hasText: '同步完成' }).count(), 0);
  assert.equal(await label.innerText(), '同步失败');
  assert.deepEqual(errors, []);
});
