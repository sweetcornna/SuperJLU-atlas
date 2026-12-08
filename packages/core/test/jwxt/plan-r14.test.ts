import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import fc from 'fast-check';
import { createSuperJLU } from '../../src/index.ts';
import { normalizePlan } from '../../src/jwxt/plan.ts';
import { resolvePlanCourses } from '../../src/jwxt/plan-matching.ts';
import { blankSaved } from '../../src/state.ts';
import { makeHost, makeSchool } from '../app/fake.ts';
import fixtures from './plan-matrix.cjs';

const { examples, groupRows, matrix, statusMatrix } = fixtures;
const cases = [...examples, ...matrix, ...statusMatrix];

test('R16-2 / R16-4：全量同步后按修读状态筛选培养方案，并显示各课组学分', async t => {
  for (const entry of cases) await t.test(entry.title, async () => {
    const { host } = makeHost();
    const { client, responses } = makeSchool();
    const context = { XH: 'TEST-XH', PYFADM: 'TEST-FA' };
    Object.assign(responses, { grpyfacx: [context], cxxsscfa: [context], cxscfa: [context], cxxsjbxx: [context],
      cxscfakzkc: entry.plan, kzcx: groupRows, cxscfakz: groupRows, xscjcx: entry.grades,
      cxxszhxqkb: entry.slots ?? [] });
    const app = createSuperJLU(host, { client, now: () => new Date('2026-09-07T00:00:00Z') });
    const synced = await app.sync.all();
    assert.deepEqual([synced.grades.status, synced.plan.status, synced.completion.status], ['ok', 'ok', 'ok']);

    const sort = (a: string[], b: string[]) => a[0]!.localeCompare(b[0]!);
    const inPlan = { group: '必修' };
    assert.deepEqual(app.plan.courses(inPlan).map(c => [c.code, c.status, c.score || '']).sort(sort), entry.expected.slice().sort(sort));
    for (const status of ['已修', '未修', '在修', '未通过']) assert.deepEqual(app.plan.courses({ ...inPlan, status }).map(c => c.code).sort(),
      entry.expected.filter(([, value]) => value === status).map(([code]) => code).sort());
    const earned = entry.expected.filter(([, status]) => status === '已修').length * 2;
    const inProgress = entry.expected.filter(([, status]) => status === '在修').length * 2;
    const other = entry.otherEarned ?? 0;
    const groups = app.state.get().completion!.groups;
    assert.equal(groups.find(g => g.code === 'G')?.earned, earned - other);
    assert.equal(groups.find(g => g.code === 'G')?.inProgress, inProgress);
    assert.equal(groups.find(g => g.code === 'H')?.earned, other);
    assert.equal(groups.find(g => g.code === 'H')?.inProgress, 0);
  });
});

test('R16-2 / R16-4：常规组合的课程状态、成绩及课组学分与 v1 一致', () => {
  const comparable = cases.filter(entry => entry.v1Compatible);
  const command = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', `
import json, sys
from jlu_toolkit import jwxt, plan
fixture = json.load(sys.stdin)
result = []
for entry in fixture['cases']:
    grades = [g for row in entry['grades'] if (g := jwxt.row_to_grade(row))]
    slots = [jwxt.row_to_course(row) for row in entry.get('slots', [])]
    courses = plan.merge(plan.normalize(entry['plan'], {}), [], grades, slots)
    groups = plan.build_tree(plan.tree_nodes(fixture['groups']), courses)['roots']
    result.append(([(c['code'], c['status'], c['score']) for c in courses],
                   [(g['earned'], sum(c['credit'] for c in g['courses'] if c['status'] == '在修')) for g in groups]))
print(json.dumps(result))
`], { cwd: new URL('../../../../', import.meta.url), input: JSON.stringify({ cases: comparable, groups: groupRows }),
    encoding: 'utf8', env: { ...process.env, JLU_TOOLKIT_NO_KEYRING: '1' } });
  assert.equal(command.status, 0, command.stderr || String(command.error));
  const results = JSON.parse(command.stdout);
  assert.equal(results.length, comparable.length);
  for (const [index, result] of results.entries()) {
    const entry = comparable[index]!;
    const credit = (status: string) => entry.expected.filter(([, value]) => value === status).length * 2;
    assert.deepEqual(result, [entry.expected, [[credit('已修'), credit('在修')], [0, 0]]], entry.title);
  }
});

test('R14-1：教务展示名称不会覆盖课程号与替代号', () => {
  fc.assert(fc.property(fc.nat(), fc.nat(), fc.nat(), (code, recognized, replaced) => {
    const [course] = normalizePlan([{
      KCM: '专业英语', KCH: `C${code}`, KCH_DISPLAY: '专业英语',
      RDKCH: `R${recognized}`, RDKCH_DISPLAY: '英语阅读',
      TDKCH: `T${replaced}`, TDKCH_DISPLAY: '英语写作',
    }]);
    assert.deepEqual([course!.code, course!.substituteFrom, course!.substituteTo],
      [`C${code}`, `R${recognized}`, `T${replaced}`]);
  }));
});

test('R15-4：肯定标记不同写法均通过，「修读状态码」1 不按标记解释', () => {
  fc.assert(fc.property(fc.nat(), fc.constantFrom('SFTG', 'SFWC', 'SFXD'), fc.constantFrom('1', 1, '是', true),
    (code, field, marker) => {
      const row = { KCM: '专业英语', KCH: `C${code}`, SFXK: '1' };
      const courses = normalizePlan([{ ...row, [field]: marker }, { ...row, KCH: `D${code}`, XDZTDM: '1' }]);
      assert.deepEqual(resolvePlanCourses(courses, [], []).map(course => course.status), ['已修', '在修']);
    }));
});

test('R16-2：否定标记的写法不影响按选课与课表判定未出分的课程', () => {
  fc.assert(fc.property(fc.nat(), fc.constantFrom('SFTG', 'SFWC', 'SFXD'), fc.constantFrom('0', 0, '否', false),
    (code, field, marker) => {
      const row = { KCM: '专业英语', [field]: marker };
      const courses = normalizePlan([{ ...row, KCH: `C${code}`, SFXK: '1' }, { ...row, KCH: `D${code}` }]);
      assert.deepEqual(resolvePlanCourses(courses, [], []).map(course => course.status), ['在修', '未修']);
    }));
});

test('R16-2：更新后离线打开旧培养方案，选课不会被旧缓存的否定标记覆盖', async () => {
  const { host, values, record } = makeHost();
  const courses = normalizePlan([
    { KCH: 'X1', KCM: '已选课程', XF: 3, SFXK: 1 },
    { KCH: 'X2', KCM: '未选课程', XF: 2 },
    { KCH: 'X3', KCM: '已完成课程', XF: 1 },
  ]);
  Object.assign(courses[0]!, { flagStatus: '未通过' });
  Object.assign(courses[1]!, { flagStatus: '未修' });
  Object.assign(courses[2]!, { flagStatus: '已修' });
  values.set('core_state', { ...blankSaved(), plan: { courses, nodes: [], fetchedAt: '' } });
  const app = createSuperJLU(host);
  await app.init();
  assert.equal(record.network, 0);
  assert.deepEqual(app.plan.courses().map(c => c.status), ['在修', '未修', '已修']);
});
