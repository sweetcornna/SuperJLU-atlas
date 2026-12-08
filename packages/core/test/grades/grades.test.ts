import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { builtinSchemes, computeGrades, createGradeRules, makeGrades, restoreSchemes } from '../../src/grades/index.ts';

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
  assert.equal(rules.pointOf(data[1]!, 'jlu-2016'), 3.2);
  assert.equal(data[4]!.builtin.scholarship, false);
  const scheme = restoreSchemes({ 我的: ['T|设计'] }, { 我的: { base: 'scholarship', overrides: {} } })[0]!;
  const result = computeGrades(data, scheme, 'reported', rules, null);
  assert.equal(result.gpa, 3.1);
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
