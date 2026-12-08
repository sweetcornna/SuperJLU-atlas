const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const a = require('../miniprogram/utils/academic');
const core = require('../miniprogram/vendor/core');
const { calculate, fromV1, selection } = require('../miniprogram/utils/grades');

test('teaching weeks are core calendar days in Shanghai, including before semester', () => {
  const schedule = a.schedule({ calendar: { total_weeks: 20 } }, '2026-09-07');
  assert.equal(schedule.weekOf('2026-09-07'), 1);
  assert.equal(schedule.weekOf('2026-09-13'), 1);
  assert.equal(schedule.weekOf('2026-09-14'), 2);
  assert.equal(schedule.weekOf('2026-09-06'), 0);
  assert.equal(schedule.currentWeek('2026-09-06'), null);
  assert.equal(a.validDay('2026-02-31'), false);
  assert.equal(a.iso(new Date('2026-09-06T18:00:00Z')), '2026-09-07');
});

test('week, day and next course use core periods, with an ongoing class before a later class', () => {
  const c = (name, start, end, weeks) => ({ name, weekday: 1, start, end, weeks });
  const snapshot = { courses: [c('odd', 3, 4, [1, 3]), c('all', 1, 2, [1, 2, 3]), c('overlap', 2, 2, [1])],
    periods: { 1: ['08:10','08:50'], 2: ['08:55','09:40'], 3: ['10:00','10:45'], 4: ['10:55','11:40'] } };
  const schedule = a.schedule(snapshot, '2026-09-07');
  assert.deepEqual(schedule.week(2).map(course => course.name), ['all']);
  assert.deepEqual(schedule.week(3).map(course => course.name), ['all','odd']);
  assert.equal(schedule.day('2026-09-07')[0].time, '08:10 – 09:40');
  assert.equal(schedule.next(new Date('2026-09-07T09:00:00+08:00')).when, '上课中');
  assert.equal(schedule.next(new Date('2026-09-07T09:40:00+08:00')).name, 'odd');
  assert.equal(schedule.next(new Date('2026-09-07T12:00:00+08:00')).when, '09-14 08:10');
  assert.equal(a.schedule(snapshot, '').next(), null);
  assert.equal(a.schedule(snapshot, '').week(3).length, 2);
});

const rules = core.createGradeRules();
const prefs = { gpaRule: 'auto', cohort: null };
test('core-B48: failed and pass/fail grades use the same weighted results as the other clients', () => {
  const grades = fromV1([{name:'a',score:'40',credit:2}, {name:'b',score:'90',credit:4}, {name:'c',score:'通过',credit:2}]);
  const selected = selection(grades);
  const result = calculate(grades, selected, rules, prefs);
  assert.equal(result.average, '73.33'); // v1 used 55 for the 40.
  assert.equal(result.gpa, '2.667');
  assert.equal(result.count, 2);
  assert.equal(result.credits, 6);
});

test('core calculation counts failing zero and estimates a missing reported point', () => {
  const grades = fromV1([{name:'a',score:'0',credit:2,point:null}]);
  const result = calculate(grades, selection(grades), rules, { ...prefs, gpaRule: 'reported' });
  assert.equal(result.average, '0.00');
  assert.equal(result.gpa, '0.000');
  assert.match(result.note, /估算/);
  assert.equal(calculate(grades, {}, rules, prefs).average, '—');
});

test('levels, point boundaries, invalid values and built-in selections use core rules', () => {
  const make = (score, name='课程', nature='必修') => fromV1([{ name, score, nature, credit: 2 }])[0];
  assert.equal(make('优秀').score, 95);
  assert.equal(rules.pointOf(make('良好'), 'jlu-2016'), 3.5); // 旧版规则与 v1 逐课一致（REV3-21）
  assert.equal(rules.pointOf(make('60'), 'jlu-2016'), 1);
  assert.equal(rules.pointOf(make('100'), 'jlu-2016'), 4);
  assert.equal(rules.pointOf(make('59'), 'jlu-2016'), 0);
  assert.equal(rules.pointOf(make('不通过'), 'jlu-2016'), 0); // v1 LEVEL：不通过 → 0
  assert.equal(make('101').score, null);
  assert.equal(make('90','体育Ⅰ').builtin.postgraduate, false);
  assert.equal(make('90','大学英语').builtin.scholarship, false);
  assert.equal(make('90','专业课','限选').builtin.postgraduate, false);
  assert.equal(make('90','数据结构').builtin.scholarship, true);
});
test('exam dates use school timezone, including ongoing and undated exams', () => {
  const now = Date.parse('2026-10-17T14:00:00+08:00');
  const items = a.examList([{name:'next',start:'2026-11-03T08:00',end:'2026-11-03T10:00'},
    {name:'now',start:'2026-10-17T13:30',end:'2026-10-17T15:30'}, {name:'unknown',start:''}], now);
  assert.deepEqual(items.map(e=>e.name), ['now','next','unknown']);
  assert.equal(items[0].countdown, '进行中');
  assert.equal(items[0].past, false);
  assert.equal(items[2].unknown, true);
});

function coreWithoutBrowserGlobals() {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/vendor/core'), 'utf8'), { module });
  return module.exports;
}

test('core handles BOM, quoted courses and duplicate identities without TextDecoder or DOM', () => {
  const miniCore = coreWithoutBrowserGlobals();
  const bytes = Buffer.from('\ufeff课程,学分,成绩,绩点\r\n"课程,一",3,90,4\r\n"课程,一",3,85,3.5');
  const { grades } = miniCore.importGrades('test.csv', bytes);
  assert.equal(grades[0].name, '课程,一');
  assert.notEqual(grades[0].key, grades[1].key);
  assert.equal(grades[0].reportedPoint, 4);
  const gb = Buffer.from('bfceb3cc2cd1a7b7d62cb3c9bca80ab2e2cad42c332c3930', 'hex');
  assert.equal(miniCore.importGrades('gb.csv', gb).grades[0].name, '测试');
});

test('core file imports preserve missing reported points and reject malformed CSV', () => {
  assert.equal(core.importGrades('test.csv', Buffer.from('课程,学分,成绩\n数学,3,90')).grades[0].reportedPoint, null);
  assert.throws(() => core.importGrades('test.csv', Buffer.from('课程,学分,成绩\n"未闭合,3,90')));
  assert.throws(() => core.importGrades('test.csv', Buffer.from('错误列,成绩\n课程,90')));
});

test('quoted CSV grade fields round-trip through core for strings with punctuation and emoji', () => {
  const csv = value => '"' + value.replace(/"/g, '""') + '"';
  const alphabet = ['语', ',', '"', '📚', '；', '+', '，', "'"];
  for (let i = 0; i < 64; i++) {
    const name = '课程' + Array.from({length: 10}, (_, j) => alphabet[(i * 7 + j * j + (i >> (j % 3))) % alphabet.length]).join('');
    const bytes = Buffer.from('课程名称,学分,成绩\r\n' + csv(name) + ',2,90\r\n');
    assert.equal(core.importGrades('test.csv', bytes).grades[0].name, name);
  }
});
