import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import fc from 'fast-check';
import { createSuperJLU } from '../../src/index.ts';
import { normalizePlan } from '../../src/jwxt/plan.ts';
import { resolvePlanCourses } from '../../src/jwxt/plan-matching.ts';
import { makeHost, makeSchool } from '../app/fake.ts';
import fixtures from './plan-matrix.cjs';

const { examples, groupRows, matrix } = fixtures;

test('R14-1 / R15-2 / R15-4：全量同步后按修读状态筛选培养方案，并显示各课组学分', async t => {
  for (const entry of [...examples, ...matrix]) await t.test(entry.title, async () => {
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
    for (const status of ['已修', '未修']) assert.deepEqual(app.plan.courses({ ...inPlan, status }).map(c => c.code).sort(),
      entry.expected.filter(([, value]) => value === status).map(([code]) => code).sort());
    const earned = entry.expected.filter(([, status]) => status === '已修').length * 2;
    const other = entry.otherEarned ?? 0;
    const groups = app.state.get().completion!.groups;
    assert.equal(groups.find(g => g.code === 'G')?.earned, earned - other);
    assert.equal(groups.find(g => g.code === 'H')?.earned, other);
  });
});

test('R14-1 / R15-4：单门同名唯一与仅返回 SFTG=1 时，课程状态、成绩和课组学分与 v1 一致', () => {
  const cases = [...matrix, ...examples].filter(entry => entry.v1Compatible);
  const command = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', `
import json, sys
from jlu_toolkit import jwxt, plan
fixture = json.load(sys.stdin)
result = []
for entry in fixture['cases']:
    grades = [jwxt.row_to_grade(row) for row in entry['grades']]
    courses = plan.merge(plan.normalize(entry['plan'], {}), [], grades)
    groups = plan.build_tree(plan.tree_nodes(fixture['groups']), courses)['roots']
    result.append(([(c['code'], c['status'], c['score']) for c in courses], [g['earned'] for g in groups]))
print(json.dumps(result))
`], { cwd: new URL('../../../../', import.meta.url), input: JSON.stringify({ cases, groups: groupRows }),
    encoding: 'utf8', env: { ...process.env, JLU_TOOLKIT_NO_KEYRING: '1' } });
  assert.equal(command.status, 0, command.stderr || String(command.error));
  assert.deepEqual(JSON.parse(command.stdout), cases.map(entry => [entry.expected, [2, 0]]));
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
