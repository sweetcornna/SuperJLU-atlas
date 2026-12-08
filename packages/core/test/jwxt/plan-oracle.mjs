import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { normalizePlan, parseCompletion, planNodes, renderCompletion } from '../../src/jwxt/plan.ts';
import { parseCourse, parseGrades } from '../../src/jwxt/rows.ts';
import { buildWorld } from '../../../sim/src/world.ts';
import fixtures from './plan-matrix.cjs';
import replay from './plan-replay.cjs';

const root = new URL('../../../../', import.meta.url);
const { recorded, parentRows, flatRows } = replay;
const sim = buildWorld();
const cases = [
  ...fixtures.statusMatrix.map((entry, index) => ({ ...entry, id: `M${index + 1}`, tree: fixtures.groupRows })),
  ...[...fixtures.matrix, ...fixtures.examples].map((entry, index) => ({ ...entry, id: `E${index + 1}`, tree: fixtures.groupRows })),
  { id: '回放', title: 'tests/fixtures/replay/replay.json', tree: parentRows, plan: recorded.cxscfakzkc.rows,
    grades: recorded.xscjcx?.rows ?? [], slots: recorded.cxxszhxqkb?.rows ?? [] },
  { id: '微信', title: 'wechat/tests/phone-sync.test.js · R16-3', tree: parentRows, plan: recorded.cxscfakzkc.rows,
    summary: {}, groups: flatRows, grades: [], slots: [] },
  { id: 'bench', title: 'bench/run.mjs 共用模拟器 · 默认数据', tree: sim.planTree, plan: sim.planCourses, summary: sim.completion,
    groups: sim.completionGroups, grades: sim.grades, slots: sim.schedule },
];

const python = `
import json, sys
from jlu_toolkit import jwxt, meta, plan

def project(entry):
    grades = [g for row in entry['grades'] if (g := jwxt.row_to_grade(row))]
    slots = [s for row in entry.get('slots', []) if (s := jwxt.row_to_course(row))]
    courses = plan.merge(plan.normalize(entry['plan'], {}), [], grades, slots)
    nodes = plan.tree_nodes(entry['tree'])
    completion = meta.parse_completion(entry.get('summary', {}), {}, entry.get('groups', []))
    tree = plan.build_tree(nodes, courses, completion['groups'])
    groups = {}

    def visit(node):
        in_progress = sum(visit(child) for child in node['children'])
        in_progress += sum(plan.credit_of(c) for c in node['courses'] if c['status'] == '在修')
        groups[node['code']] = [node['earned'], in_progress]
        return in_progress

    for node in tree['roots']:
        visit(node)
    unmatched = tree['unmatched']
    if unmatched:
        groups['unmatched'] = [sum(plan.credit_of(c) for c in unmatched if c['status'] == '已修'),
                               sum(plan.credit_of(c) for c in unmatched if c['status'] == '在修')]
    return dict(courses=[[c['code'], c['name'], c['status'], plan.credit_of(c)] for c in courses], groups=groups)

print(json.dumps([project(entry) for entry in json.load(sys.stdin)]))
`;

function atlas(entry) {
  const tree = { nodes: planNodes(entry.tree), courses: normalizePlan(entry.plan), fetchedAt: '' };
  const completion = entry.summary ? parseCompletion(entry.summary, {}, entry.groups, '') : null;
  const slots = (entry.slots ?? []).map(parseCourse).filter(Boolean);
  const view = renderCompletion(completion, tree, parseGrades(entry.grades), slots);
  const courses = [], groups = {};
  function visit(group) {
    courses.push(...group.courses.map(c => [c.code, c.name, c.status, c.credit]));
    groups[group.code] = [group.earned, group.inProgress];
    group.children.forEach(visit);
  }
  view.groups.forEach(visit);
  return { courses, groups };
}

function sorted({ courses, groups }) {
  return { courses: courses.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), groups };
}

export function comparePlan() {
  const command = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', python], {
    cwd: root, input: JSON.stringify(cases), encoding: 'utf8',
    env: { ...process.env, JLU_TOOLKIT_NO_KEYRING: '1' },
  });
  assert.equal(command.status, 0, command.stderr || String(command.error));
  const results = JSON.parse(command.stdout);
  assert.equal(results.length, cases.length);
  return cases.map((entry, i) => {
    const current = sorted(atlas(entry)), v1 = sorted(results[i]);
    return { ...entry, current, v1, different: !isDeepStrictEqual(current, v1) };
  });
}

// 与 v1 有意不同的格（其余格与回放必须与 v1 一致）：
// 教务明确写「未通过」时保留；同名多门不同课程号时不借用成绩（R14-1）、不按课名判在修（R15-2）。
export const intentional = new Map([
  ['E50', '明确修读文字'],
  ...[15, 17, 43].map(id => [`E${id}`, 'R14-1 同名不同课程号']),
  ...[26, 30, 31].map(id => [`E${id}`, 'R15-2 同名不同课程号']),
]);

function format({ courses, groups }) {
  const status = courses.map(([code, name, value]) => `${code || name} ${value}`).join('、');
  const credits = Object.keys(groups).sort().map(code => `${code} ${groups[code].join('/')}`).join('、');
  return `${status} ／ ${credits}`;
}

if (!process.env.NODE_TEST_CONTEXT && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = comparePlan();
  console.log('| 格 | 用例 | Atlas 状态及课组已获/在修 | v1 状态及课组已获/在修 | 比较 |');
  console.log('|---|---|---|---|---|');
  for (const { id, title, current, v1, different } of result) {
    if (!process.argv.includes('--diff') || different) {
      console.log(`| ${id} | ${title} | ${format(current)} | ${format(v1)} | ${different ? intentional.get(id) ?? '回归' : '一致'} |`);
    }
  }
  console.log(`共 ${result.length} 组，${result.filter(entry => entry.different).length} 组不同。`);
}
