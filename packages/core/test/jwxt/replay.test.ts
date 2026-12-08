import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { NetworkError } from '../../src/internal.ts';
import type { SchoolClient } from '../../src/internal.ts';
import { createJwxtBatch } from '../../src/jwxt/index.ts';
import { GPA_ENDPOINT, gpaPaths } from '../../src/jwxt/official.ts';
import { renderCompletion } from '../../src/jwxt/plan.ts';
import { parseAdjustment, parseCalendar, parseCourse, parseGrades, parsePeriods } from '../../src/jwxt/rows.ts';

const root = new URL('../../../../', import.meta.url);
const replay = JSON.parse(readFileSync(new URL('tests/fixtures/replay/replay.json', root), 'utf8'));
const sample = {
  course: { KCM: '高等数学', XF: 4, SKXQ: 2, KSJC: 1, JSJC: 2, SKZC: '1011', SKJS: '张老师/0001, 李老师/0002', JASMC: '第一教学楼101', JXBID: 'C1', KCH: 'K1', ISTK: '1' },
  grade: { KCM: '微积分', XF: 5, ZCJ: null, XSZCJMC: '优秀', XNXQDM: '2025-2026-1', JD: '3.8', KCXZDM_DISPLAY: '必修' },
  calendar: { XQKSRQ: '2026/9/9', XN: '2026-2027', XQ: '1', ZZC: 20, ZJXZC: 18 },
  periods: [
    { DM: 1, KSSJ: 800, JSSJ: '08:45:00', XXXQ: 'A' }, { DM: 2, KSSJ: '8:55', JSSJ: '0940', XXXQ: 'A' },
    { DM: 1, KSSJ: '10:00', JSSJ: '10:45', XXXQ: 'B' }, { DM: 3, SFSY: '0', XXXQ: 'A' },
  ],
  adjustment: { KCM: '高等数学', JXBID: 'C1', SKXQ: 2, KSJC: 1, JSJC: 2, SKZC: '0010', XSKXQ: 4, XKSJC: 5, XJSJC: 6,
    XZCMC: '第3周', XJASMC: '前卫-第三教学楼-第七阶梯', XSKJS: '李老师/01', SQSJ: '2026-09-09 08:00' },
};
const fixedClock = { now: () => new Date('2026-09-07T00:00:00Z') };

function fake() {
  const calls: { app: string; path: string; form: Record<string, string | number> }[] = [];
  const values = new Map<string, unknown>();
  const replies = { ...replay };
  const persist = { get: async (key: string) => values.get(key) ?? null, set: async (key: string, value: unknown) => { values.set(key, value); }, delete: async (key: string) => { values.delete(key); } };
  const client: SchoolClient = {
    route: 'direct', async request() { throw new Error('仅使用本地回放'); },
    async emap(app, path, form = {}) {
      calls.push({ app, path, form });
      if (!(path in replies)) throw new NetworkError('http', '本地回放没有该接口', 404);
      return replies[path];
    },
    rewrite: url => url, stats: () => ({ requests: calls.length, totalMs: 0 }),
  };
  return { calls, values, replies, persist, client };
}

test('录制教务响应与 v1 Python 解析、课组树和培养方案投影一致', async () => {
  const { client, persist } = fake();
  const batch = createJwxtBatch(client, persist, fixedClock);
  const [gpa, plan] = await Promise.all([batch.fetch.officialGpa(), batch.fetch.plan()]);
  const command = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', `
import dataclasses, json, sys
from jlu_toolkit import adjust, jwxt, meta, plan
sample = json.load(sys.stdin)
replay = json.load(open('tests/fixtures/replay/replay.json', encoding='utf8'))
def rows(suffix, key):
    return next(v for k,v in replay.items() if k.endswith('/' + suffix + '.do'))['datas'][key]['rows']
cp = plan.merge(plan.normalize(rows('cxscfakzkc', 'cxscfakzkc'), {}), [])
tree = plan.build_tree(plan.tree_nodes(rows('kzcx', 'kzcx')), cp)
print(json.dumps({
    'course': dataclasses.asdict(jwxt.row_to_course(sample['course'])),
    'grade': dataclasses.asdict(jwxt.row_to_grade(sample['grade'])),
    'calendar': meta.parse_calendar(sample['calendar']),
    'periods': meta.parse_periods(sample['periods']),
    'adjustment': adjust.row_to_adjustment(sample['adjustment']).to_dict(),
    'gpa': meta.parse_official_gpa(rows('rxylgpacxcx', 'rxylgpacxcx')[0])['items'],
    'plan': [[c['code'],c['name'],c['credit'],c['group_code'],c['score'],c['term']] for c in cp],
    'groups': [[n['code'], n['earned']] for n in tree['roots']],
}))
`], { cwd: fileURLToPath(root), input: JSON.stringify(sample), encoding: 'utf8', env: { ...process.env, JLU_TOOLKIT_NO_KEYRING: '1' } });
  assert.equal(command.status, 0, command.stderr || String(command.error));
  const expected = JSON.parse(command.stdout);
  const { name, teacher, place: location, weekday, periods: [start, end], weeks, classId: jxbid, code: kch, note } = parseCourse(sample.course)!;
  assert.deepEqual({ name, teacher, location, weekday, start, end, weeks, jxbid, kch, adj: '', istk: !!note }, expected.course);
  const grade = parseGrades([sample.grade])[0]!;
  assert.deepEqual({ name: grade.name, credit: grade.credit, score: grade.scoreText, term: grade.term,
    jw_point: grade.reportedPoint, nature: grade.nature }, expected.grade);
  const calendar = parseCalendar(sample.calendar, '2026-2027-1')!;
  assert.deepEqual([calendar.termId, calendar.termStart, calendar.weeks], [expected.calendar.term, expected.calendar.first_monday, expected.calendar.total_weeks]);
  assert.deepEqual(Object.fromEntries(parsePeriods(sample.periods).map(period => [period.n, [period.start, period.end]])), expected.periods);
  const item = parseAdjustment(sample.adjustment)!;
  const pattern = (value: NonNullable<typeof item.old>) => ({ weekday: value.weekday, start: value.periods[0], end: value.periods[1], weeks: value.weeks });
  assert.deepEqual({ name: item.course, jxbid: item.classId, old: pattern(item.old!), new: pattern(item.replacement!), kind: item.label,
    new_location: item.place, new_teacher: item.teacher, applied_at: item.appliedAt }, expected.adjustment);
  assert.deepEqual(gpa.items, expected.gpa);
  assert.deepEqual(plan.courses.map(c => [c.code, c.name, c.credit, c.groupCode, c.score, c.term]), expected.plan);
  assert.deepEqual(renderCompletion(null, plan, [], [])?.groups.filter(g => g.code !== 'unmatched').map(g => [g.code, g.earned]), expected.groups);
});

test('core-B24：编码路径优先，上次成功路径优先，错误路径在成功后替换', async () => {
  const { replies, client, calls, persist, values } = fake();
  replies[gpaPaths[1]!] = replay[gpaPaths[0]!];
  delete replies[gpaPaths[0]!];
  await createJwxtBatch(client, persist, fixedClock).fetch.officialGpa();
  assert.deepEqual(calls.slice(0, 2).map(c => c.path), gpaPaths.slice(0, 2));
  assert.equal(values.get(GPA_ENDPOINT), gpaPaths[1]);
  calls.length = 0;
  await createJwxtBatch(client, persist, fixedClock).fetch.officialGpa();
  assert.equal(calls[0]?.path, gpaPaths[1]);
  replies[gpaPaths[0]!] = replay[gpaPaths[0]!];
  delete replies[gpaPaths[1]!];
  calls.length = 0;
  await createJwxtBatch(client, persist, fixedClock).fetch.officialGpa();
  assert.deepEqual(calls.slice(0, 2).map(c => c.path), [gpaPaths[1], gpaPaths[0]]);
  assert.equal(values.get(GPA_ENDPOINT), gpaPaths[0]);
});

test('core-B26：方案课回退进入正确的教务应用，拒绝全校规模的数据', async () => {
  const { replies, client, calls, persist } = fake();
  delete replies['/jwapp/sys/xywccx/modules/xywccx/cxscfakzkc.do'];
  replies['/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do'] = { datas: { kzkccx: { totalSize: 239471, rows: [{ KCH: 'X', KCM: 'Y' }] } } };
  await assert.rejects(() => createJwxtBatch(client, persist, fixedClock).fetch.plan(), /超出个人查询范围/);
  const fallback = calls.filter(c => c.path.endsWith('/modules/pyfa/kzkccx.do'));
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0]?.app, 'jwpubapp');
});

test('core-B9/B35：查询学期不可用时先保留缓存，有学期才发考试请求', async () => {
  const { client, persist, calls, replies } = fake();
  const exams = '/jwapp/sys/studentWdksapApp/WdksapController/cxxsksap.do';
  replies[exams] = { datas: { cxxsksap: { rows: [] } } };
  await assert.rejects(() => createJwxtBatch(client, persist, fixedClock).fetch.exams(), /当前学期/);
  assert.ok(!calls.some(call => call.path === exams));
  await createJwxtBatch(client, persist, fixedClock, { term: '2026-2027-1' }).fetch.exams();
  assert.equal(JSON.parse(String(calls.at(-1)?.form.requestParamStr)).XNXQDM, '2026-2027-1');
});

test('R3-3：成绩分页拒绝重复记录，保留不同编号的重修', async () => {
  const { client, persist } = fake();
  const emap = client.emap.bind(client);
  let repeated = true;
  client.emap = async <T>(app: string, path: string, form?: Record<string, string | number>) => {
    if (!path.endsWith('/xscjcx.do')) return emap<T>(app, path, form);
    const grade = { KCM: '数学', XF: 2, ZCJ: 90, WID: repeated ? 'same' : String(form?.pageNumber) };
    return { datas: { xscjcx: { rows: [grade], totalSize: 3 } } } as T;
  };
  await assert.rejects(() => createJwxtBatch(client, persist, fixedClock).fetch.grades(), /分页/);
  repeated = false;
  assert.equal((await createJwxtBatch(client, persist, fixedClock).fetch.grades()).length, 3);
});

test('R3-4：缺少课组编号时按唯一名称归入基础课组', async () => {
  const { client, persist, replies } = fake();
  replies['/jwapp/sys/xywccx/modules/xywccx/cxscfakzkc.do'] = {
    datas: { cxscfakzkc: { rows: [{ KCH: 'MA', KCM: '微积分', KZM: '基础课组', XF: 3, ZCJ: 85 }] } },
  };
  replies['/jwapp/sys/xsfacx/modules/pyfacxepg/kzcx.do'] = {
    datas: { kzcx: { rows: [{ KZH: 'G', KZM: '基础课组', YQXF: 3 }] } },
  };
  const plan = await createJwxtBatch(client, persist, fixedClock).fetch.plan();
  assert.deepEqual(renderCompletion(null, plan, [], [])?.groups.map(g => [g.name, g.earned]), [['基础课组', 3]]);
});

test('core-B1：考试主端点使用 requestParamStr，旧端点使用平铺学期参数', async () => {
  const prefix = '/jwapp/sys/studentWdksapApp/';
  const main = prefix + 'WdksapController/cxxsksap.do';
  const legacy = prefix + 'modules/wdksap/wdksap.do';
  const term = '2026-2027-1';
  const f = fake();
  for (const fallback of [false, true]) {
    f.calls.length = 0;
    Object.assign(f.replies, {
      [legacy]: { datas: { wdksap: { rows: [{ KCM: '旧版考试' }] } } },
      ...(fallback ? {} : { [main]: { datas: { cxxsksap: { rows: [{ KCM: '新版考试' }] } } } }),
    });
    if (fallback) delete f.replies[main];
    const exams = await createJwxtBatch(f.client, f.persist, fixedClock, { requestedTerm: term }).fetch.exams();
    assert.deepEqual(exams.map(exam => exam.name), [fallback ? '旧版考试' : '新版考试']);
    assert.deepEqual(f.calls.map(call => call.path), fallback ? [main, legacy] : [main]);
    assert.equal(JSON.parse(String(f.calls[0]?.form.requestParamStr)).XNXQDM, term);
    if (fallback) assert.deepEqual(f.calls[1]?.form, { XNXQDM: term, '*order': '-KSRQ,-KSSJMS' });
  }
});
