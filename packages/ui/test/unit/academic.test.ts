// 学业页纯逻辑：ui-B17（重算任务的 progress 从不显示）复现；"提交结果未知"与"未提交的普通失败"分类——用真实核心的
// createAcademicModule（假 SchoolClient，不访问学校服务器）跑出各条路径的真实文案来对照。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allCodes, classifyJob, countCourses, credit, progressOf, ratio, remaining, showsSubmitted, statusCounts } from '../../src/pages/academic/logic.ts';
import { COMPLETION_GROUPS } from '../../src/fake/data.ts';
import { createAcademicModule } from '../../../core/src/academic/index.ts';
import { fakeClient, response } from '../../../core/test/network/fake.ts';

/** v1 ui_page.py:674-677：只把 message 写进一行文字，progress 字段被丢弃。 */
const v1JobLine = (j: { message?: string; progress?: number }) => j.message ?? '';

test('ui-B17 复现：v1 只显示文字、丢掉 progress；新实现给出 0–1 进度（缺失时为不确定进度）', () => {
  const j = { state: 'running' as const, progress: 25, message: '教务正在重新计算，请稍候。' };
  assert.doesNotMatch(v1JobLine(j), /25/, 'v1 的错误行为：看不到进度');
  assert.equal(progressOf(j), 0.25);
  assert.equal(progressOf({ state: 'running' }), null);
  assert.equal(progressOf({ state: 'running', progress: 140 }), 1);
  assert.equal(progressOf({ state: 'running', progress: -3 }), 0);
  assert.equal(progressOf({ state: 'running', progress: Number.NaN }), null);
});

test('分类：只有"没提交"的失败可直接重试；提交后/读不到任务/超时一律"结果未知"', () => {
  const err = (message: string) => ({ state: 'error' as const, message });
  assert.equal(classifyJob(err('暂时无法请求计算，请检查登录与网络。'), false), 'failed');
  assert.equal(classifyJob(err('暂时无法请求计算，请检查登录与网络。'), true), 'unknown', '之前已看到提交后的进度，就不能当成没提交');
  assert.equal(classifyJob(err('尚未确认教务计算完成。请稍后从教务更新，或到教务网站查看。'), false), 'unknown');
  assert.equal(classifyJob(err('本地没有这次重算任务'), false), 'unknown', '应用重启后任务丢了：可能已提交');
  assert.equal(classifyJob(err(''), false), 'unknown', '没有文案时保守处理');
  assert.equal(classifyJob(err('请先退出演示模式'), false), 'failed');
  assert.equal(classifyJob({ state: 'running', progress: 10 }, false), 'running');
  assert.equal(classifyJob({ state: 'done', progress: 100 }, false), 'done');
  assert.equal(showsSubmitted({ state: 'running', message: '正在请求教务重新计算。' }), false);
  assert.equal(showsSubmitted({ state: 'running', message: '教务正在重新计算，请稍候。' }), true);
  assert.equal(showsSubmitted({ state: 'running', progress: 30 }), true);
});

const tick = () => new Promise<void>(r => setImmediate(r));

test('对照真实核心：提交前失败 → failed；提交请求断线 → unknown；轮询有进度 → running 且已提交', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const summary = { datas: { cxxsscfa: { rows: [{ XH: 's', PYFADM: 'p', CZSJ: 'T1' }] } } };
  // 1) 读培养方案就失败：没有提交
  const a = createAcademicModule({ client: fakeClient({ async emap() { throw new Error('断网'); } }), clock: { now: () => new Date() } });
  const ja = (await a.recalculate(true)).jobId;
  assert.equal(classifyJob(await a.job(ja), false), 'running');
  await tick(); await tick();
  const ea = await a.job(ja);
  assert.equal(ea.state, 'error');
  assert.equal(classifyJob(ea, false), 'failed', ea.message);
  // 2) 提交请求本身断线：教务可能已收到
  const b = createAcademicModule({ client: fakeClient({ async emap<T>() { return summary as T; }, async request() { throw new Error('断线'); } }), clock: { now: () => new Date() } });
  const jb = (await b.recalculate(true)).jobId;
  await tick(); await tick(); await tick();
  const eb = await b.job(jb);
  assert.equal(eb.state, 'error');
  assert.equal(classifyJob(eb, false), 'unknown', eb.message);
  // 3) 已提交，轮询到 1/4：有进度
  const c = createAcademicModule({
    client: fakeClient({
      async emap<T>() { return summary as T; },
      async request(_m, url) { return url.endsWith('/bysc.do') ? response('{"code":0}', url) : response(JSON.stringify({ datas: { byscjd: { rows: [{ ZS: '4', YWCS: '1' }] } } }), url); },
    }), clock: { now: () => new Date() },
  });
  const jc = (await c.recalculate(true)).jobId;
  await tick(); await tick();
  t.mock.timers.tick(2000);
  await tick(); await tick();
  const rc = await c.job(jc);
  assert.deepEqual([classifyJob(rc, false), progressOf(rc), showsSubmitted(rc)], ['running', 0.25, true]);
  // 两分钟仍未确认 → unknown
  t.mock.timers.tick(120_000);
  await tick(); await tick();
  const ec = await c.job(jc);
  assert.equal(ec.state, 'error');
  assert.equal(classifyJob(ec, true), 'unknown');
});

test('对照真实核心：教务已算完但刷新学业数据失败 → calculated（只需从教务更新，不再提交）', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const onCalculated of [async () => '学业资料刷新失败，请从教务重新同步。', async () => { throw new Error('断网'); }]) {
    let reads = 0;
    const m = createAcademicModule({
      client: fakeClient({
        async emap<T>() { reads++; return { datas: { cxxsscfa: { rows: [{ XH: 's', PYFADM: 'p', CZSJ: reads > 1 ? 'T2' : 'T1' }] } } } as T; },
        async request(_m, url) { return url.endsWith('/bysc.do') ? response('{"code":0}', url) : response(JSON.stringify({ datas: { byscjd: { rows: [{ ZS: '4', YWCS: '4' }] } } }), url); },
      }), clock: { now: () => new Date() }, onCalculated,
    });
    const id = (await m.recalculate(true)).jobId;
    await tick(); await tick();
    t.mock.timers.tick(2000);
    for (let i = 0; i < 6; i++) await tick();
    const r = await m.job(id);
    assert.equal(r.state, 'error', JSON.stringify(r));
    assert.match(r.message ?? '', /^教务已重新计算/);
    assert.equal(classifyJob(r, true), 'calculated', r.message);
  }
  assert.equal(classifyJob({ state: 'error', message: '教务已重新计算。学业资料刷新中断，请从教务重新同步。' }, false), 'calculated');
});

test('课组统计与进度', () => {
  const counts = statusCounts(COMPLETION_GROUPS);
  assert.equal(counts.all, counts.已修 + counts.在修 + counts.未修 + counts.未通过);
  assert.ok(counts.未通过 >= 1 && counts.在修 >= 1);
  const sel = COMPLETION_GROUPS.find(g => g.children.length)!;
  assert.equal(countCourses(sel, 'all'), sel.children.reduce((s, c) => s + c.courses.length, 0) + sel.courses.length);
  assert.equal(countCourses(sel, '未通过'), 0);
  assert.ok(allCodes(COMPLETION_GROUPS).includes(sel.children[0]!.code), '含子课组');
  assert.deepEqual([ratio(5, 10), ratio(12, 10), ratio(0, 0), ratio(2, 0)], [0.5, 1, 0, 1]);
  assert.deepEqual([remaining({ required: 10, earned: 7.5 }), remaining({ required: 10, earned: 12 })], [2.5, 0]);
  assert.deepEqual([credit(3), credit(2.5), credit(1 / 3)], ['3', '2.5', '0.33']);
});
