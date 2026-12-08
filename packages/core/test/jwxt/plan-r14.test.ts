import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import fc from 'fast-check';
import { createSuperJLU } from '../../src/index.ts';
import { normalizePlan } from '../../src/jwxt/plan.ts';
import { makeHost, makeSchool } from '../app/fake.ts';
import fixtures from './plan-matrix.cjs';

const { examples, groupRows, matrix } = fixtures;

test('R14-1：全量同步后按修读状态筛选培养方案，并显示各课组学分', async t => {
  for (const entry of [...examples, ...matrix]) await t.test(entry.title, async () => {
    const { host } = makeHost();
    const { client, responses } = makeSchool();
    const context = { XH: 'TEST-XH', PYFADM: 'TEST-FA' };
    Object.assign(responses, { grpyfacx: [context], cxxsscfa: [context], cxscfa: [context], cxxsjbxx: [context],
      cxscfakzkc: entry.plan, kzcx: groupRows, cxscfakz: groupRows, xscjcx: entry.grades });
    const app = createSuperJLU(host, { client, now: () => new Date('2026-09-07T00:00:00Z') });
    const synced = await app.sync.all();
    assert.deepEqual([synced.grades.status, synced.plan.status, synced.completion.status], ['ok', 'ok', 'ok']);

    const sort = (a: string[], b: string[]) => a[0]!.localeCompare(b[0]!);
    assert.deepEqual(app.plan.courses().map(c => [c.code, c.status, c.score || '']).sort(sort), entry.expected.slice().sort(sort));
    assert.deepEqual(app.plan.courses({ status: '未修' }).map(c => c.code).sort(),
      entry.expected.filter(([, status]) => status === '未修').map(([code]) => code).sort());
    const earned = entry.expected.filter(([, status]) => status === '已修').length * 2;
    const other = entry.otherEarned ?? 0;
    const groups = app.state.get().completion!.groups;
    assert.equal(groups.find(g => g.code === 'G')?.earned, earned - other);
    assert.equal(groups.find(g => g.code === 'H')?.earned, other);
  });
});

test('R14-1：单门同名唯一时，成绩和课组学分与 v1 jlu_toolkit 一致', () => {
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
