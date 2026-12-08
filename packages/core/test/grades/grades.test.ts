import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importGrades } from '../../src/import/index.ts';
import { parseGrades } from '../../src/jwxt/rows.ts';
import { test } from 'node:test';
import { builtinSchemes, computeGrades, createGradeRules, makeGrades, restoreSchemes, saveScheme, selectedBy } from '../../src/grades/index.ts';

test('core-B3/B47/B48/B49/B50：成绩、方案和绩点各端共用', () => {
  const data = makeGrades([
    { name: '设计', nature: '必修', credit: 2, scoreText: ' ９０分 ', term: 'T', reportedPoint: 3 },
    { name: '数学', nature: '必修', credit: 2, scoreText: '良好', term: 'T', retake: 'failed-retake' },
    { name: '工程', nature: '必修', credit: 1, scoreText: '不通过', term: 'T' },
    { name: '外语', nature: '必修', credit: 2, scoreText: '缺考', term: 'T' },
    { name: '实验', nature: '非必修', credit: 2, scoreText: '95', term: 'T' },
  ]);
  const rules = createGradeRules();
  assert.equal(rules.pointOf(data[0]!, 'jlu-2016'), 4);
  assert.equal(rules.pointOf(data[1]!, 'jlu-2016'), 3.5);
  assert.equal(data[4]!.builtin.scholarship, false);
  const scheme = restoreSchemes({ 我的: ['T|设计'] }, { 我的: { base: 'scholarship', overrides: {} } })[0]!;
  const result = computeGrades(data, scheme, 'reported', rules, null);
  assert.equal(result.gpa, 3.25);
  assert.equal(result.weightedScore, 87.5);
  assert.equal(result.estimatedPoints, 1);
  assert.deepEqual(result.excluded.map(x => x.reason), ['pass-fail', 'unparseable', 'not-selected']);
  assert.equal(builtinSchemes.length, 3);
});

test('新版默认停用，配置后仅匹配指定届别', () => {
  const rules = createGradeRules({ cohorts: { from: 2025 }, scores: [[0, 0], [80, 3.5]], levels: { 良好: 3 } });
  assert.equal(rules.effective('auto', 2025), 'jlu-new');
  assert.equal(rules.effective('auto', 2024), 'jlu-2016');
  assert.match(createGradeRules().info[1]!.summary, /待官方细则/);
});

test('REV3-21：逐课绩点和示例总绩点与 v1 Python 一致', () => {
  const fixture = fileURLToPath(new URL('../../../../tests/fixtures/grades_demo.csv', import.meta.url));
  const inputs = ['优秀', '良好', '中等', '及格', '不及格', '通过', '不通过', '合格', '优', '９０', '90分', '0', '59.99', '60', '61.25', '63.75', '85', '90', '100'];
  const home = mkdtempSync(join(tmpdir(), 'atlas-gpa-'));
  try {
    const v1 = JSON.parse(execFileSync('python3', ['-B', '-c', `
import csv, json, sys
from jlu_toolkit.core import Grade, gpa, score_to_point
with open(sys.argv[1], encoding="utf-8-sig") as f:
    rows = [Grade(r["课程名称"], float(r["学分"]), r["总成绩"], r["学年学期"]) for r in csv.DictReader(f)]
scores = json.loads(sys.argv[2]) + [g.score for g in rows]
print(json.dumps([scores, [score_to_point(s) for s in scores], gpa(rows)]))
`, fixture, JSON.stringify(inputs)], {
      cwd: new URL('../../../../', import.meta.url), encoding: 'utf8',
      env: { ...process.env, HOME: home, JLU_TOOLKIT_NO_KEYRING: '1' },
    }));
    const rules = createGradeRules();
    v1[1][v1[0].indexOf('90分')] = 4; // core-B3 extends the percentage notation accepted by v1.
    for (const retake of ['failed-retake', 'voluntary-retake', null] as const) {
      const grades = makeGrades(v1[0].map((scoreText: string) => ({ scoreText, name: scoreText, credit: 1, term: 'T', retake })));
      assert.deepEqual(grades.map(grade => rules.pointOf(grade, 'jlu-2016')), v1[1]);
    }
    const { grades } = importGrades('grades_demo.csv', readFileSync(fixture));
    const result = computeGrades(grades, builtinSchemes[2]!, 'jlu-2016', rules, null);
    assert.deepEqual({ gpa: result.gpa, credits: result.credits }, v1[2]);
  } finally {
    rmSync(home, { recursive: true });
  }
});

test('REV3-11/12：教务保留只有绩点的课程，并优先识别明确重修原因', () => {
  const grades = parseGrades([
    { KCM: '只有绩点', XF: 2, JD: 3.8 },
    { KCM: '重修', XF: 1, ZCJ: 85, CJLXDM_DISPLAY: '重修', CXYY_DISPLAY: '不及格重修' },
  ]);
  assert.deepEqual(grades.map(grade => [grade.name, grade.score, grade.retake]), [['只有绩点', null, null], ['重修', 85, 'failed-retake']]);
  const result = computeGrades(grades, builtinSchemes[2]!, 'reported', createGradeRules(), null);
  assert.deepEqual([result.courses, result.weightedScore, result.gpa], [2, 85, 3.7]);
});

test('REV3-13：重存方案后，通用课程键仍适用于新出现的同名记录', () => {
  const rows = [{ name: '高等数学', term: 'T', nature: '必修', credit: 2, scoreText: '80' }];
  const [first, second] = makeGrades([...rows, ...rows]);
  const scheme = restoreSchemes({ 我的: ['T|高等数学'] })[0]!;
  const unchanged = saveScheme(scheme, [first!], '我的', null, [first!.key]);
  const excluded = saveScheme(unchanged, [first!], '我的', null, []);
  assert.deepEqual([unchanged, excluded].map(item => [selectedBy(item, first!), selectedBy(item, second!)]), [[true, true], [false, true]]);
});

test('core-B3：同一门课的百分成绩带空格、全角数字和分字都计入旧版 GPA', () => {
  const grades = makeGrades([' 90 ', '９０ 分', '90分', '-5', '101分'].map(scoreText =>
    ({ scoreText, name: '设计', credit: 1, term: 'T' })));
  const rules = createGradeRules();
  assert.deepEqual(grades.map(grade => rules.pointOf(grade, 'jlu-2016')), [4, 4, 4, null, null]);
});
