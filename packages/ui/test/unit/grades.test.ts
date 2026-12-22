// 成绩页纯逻辑：学期标签/排序/分组、筛选、规则状态（未核实/未启用）、自定义方案即时预览与核心 computeGrades 的差分对照
// （随机成绩 × 随机勾选 × 三种规则 × 学期筛选，种子可复现）、两规则逐课差异、方案名校验。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoRule, cohortText, delta, excludedGroups, filterGrades, fmtPoint, groupByTerm, isFail, previewTotals, retakeLabel, roundEven, ruleDiff, ruleState, schemeNameError, selectedBy, sortTerms, termLabel, termLine } from '../../src/pages/grades/logic.ts';
import { builtinSchemes, computeGrades, createGradeRules, makeGrades, selectedBy as coreSelectedBy } from '../../../core/src/grades/index.ts';
import type { GpaRuleId, Grade, Scheme } from '../../src/types.ts';
import { rng } from './prng.ts';

const SCORES = ['95', '90', '89.5', '85', '78', '60', '59.9', '59', '0', '100', '优秀', '良好', '中等', '及格', '不及格', '优', '良', '通过', '不通过', '合格', '缓考', '', '７５', '88分', 'abc'];
const NATURES = ['必修', '选修', '限选', '任选', '未标注', '公共必修'];
function randomGrades(r: () => number, n: number): Grade[] {
  const rows = Array.from({ length: n }, (_, i) => {
    const s = SCORES[Math.floor(r() * SCORES.length)]!;
    return {
      term: ['2023-2024-1', '2023-2024-2', '2024-2025-1', '2024-2025-2', '2024-2025-3'][Math.floor(r() * 5)]!,
      name: ['高数', '英语', '体育', '军事理论', '物理', '实验'][Math.floor(r() * 6)]! + (r() < 0.7 ? i : ''),
      credit: [0, 0.5, 1, 1.5, 2, 3, 4, 5][Math.floor(r() * 8)]!, scoreText: s, nature: NATURES[Math.floor(r() * NATURES.length)]!,
      reportedPoint: r() < 0.5 ? Math.round(r() * 40) / 10 : null,
      ...(r() < 0.1 ? { retake: 'failed-retake' as const } : {}),
    };
  });
  return makeGrades(rows);
}

test('学期标签、排序与分组', () => {
  assert.equal(termLabel('2025-2026-1'), '2025–2026 第一学期');
  assert.equal(termLabel('2025-2026-2', true), '25–26 第二学期');
  assert.equal(termLabel('2025-2026-3'), '2025–2026 第三学期（夏季）');
  assert.equal(termLabel('2025-2026-3', true), '25–26 第三学期');
  assert.equal(termLabel(''), '未标注学期');
  assert.equal(termLabel('2025秋'), '2025秋');
  assert.deepEqual(sortTerms(['2024-2025-1', '其他', '2025-2026-2', '2024-2025-2', '2024-2025-1', '']), ['2025-2026-2', '2024-2025-2', '2024-2025-1', '其他', '']);
  const g = randomGrades(rng(7), 60);
  const groups = groupByTerm(g);
  assert.equal(groups.reduce((s, x) => s + x.items.length, 0), 60);
  assert.deepEqual(groups.map(x => x.term), sortTerms(g.map(x => x.term)));
  for (const gr of groups) assert.deepEqual(gr.items, g.filter(x => x.term === gr.term), '组内保持原顺序');
});

test('筛选：学期 + 搜索（名称/课程号/性质/成绩，全角归一）', () => {
  const g = makeGrades([
    { term: '2024-2025-1', name: '高等数学A', credit: 5, scoreText: '92', nature: '必修', code: 'MATH101' },
    { term: '2024-2025-2', name: 'Python 程序设计', credit: 2, scoreText: '优秀', nature: '选修' },
  ]);
  assert.equal(filterGrades(g, 'all', '').length, 2);
  assert.equal(filterGrades(g, '2024-2025-1', '').length, 1);
  assert.equal(filterGrades(g, 'all', 'math').length, 1);
  assert.equal(filterGrades(g, 'all', 'ＰＹＴＨＯＮ').length, 1);
  assert.equal(filterGrades(g, 'all', '选修').length, 1);
  assert.equal(filterGrades(g, '2024-2025-1', '优秀').length, 0);
});

test('不及格 / 重修标记', () => {
  const [a, b, c, d] = makeGrades([
    { term: 't', name: 'a', credit: 1, scoreText: '59' }, { term: 't', name: 'b', credit: 1, scoreText: '不及格' },
    { term: 't', name: 'c', credit: 1, scoreText: '不通过' }, { term: 't', name: 'd', credit: 1, scoreText: '60', retake: 'voluntary-retake' },
  ]) as [Grade, Grade, Grade, Grade];
  assert.deepEqual([a, b, c, d].map(isFail), [true, true, true, false]);
  assert.deepEqual([retakeLabel(a), retakeLabel({ ...a, retake: 'failed-retake' }), retakeLabel(d)], [null, '不及格重修', '主动重修']);
});

test('规则状态：未配置新版 → 未启用（而不是隐藏）；旧版未核实；教务绩点已核实；配置后的新版按 verified', () => {
  const g = randomGrades(rng(3), 40);
  const rules = createGradeRules();
  const st = Object.fromEntries(rules.info.map(i => [i.id, ruleState(i, g, (x, r) => rules.pointOf(x, r, 2024))]));
  assert.deepEqual(st, { 'jlu-2016': 'unverified', 'jlu-new': 'disabled', reported: 'verified' });
  const configured = createGradeRules({ cohorts: { from: 2025 }, scores: [[90, 4], [60, 1]], verified: false, source: '测试' });
  const nw = configured.info.find(i => i.id === 'jlu-new')!;
  assert.equal(ruleState(nw, g, (x, r) => configured.pointOf(x, r, 2025)), 'unverified');
  assert.equal(ruleState({ ...nw, summary: '按配置的表换算。' }, g, () => null), 'disabled', '一门都换算不出 → 未启用');
  assert.equal(cohortText(nw.cohorts), '2025 级及以后');
  // 「自动」选择：新版未启用 → 旧版；启用且年级在范围内 → 新版；年级未知 → 旧版
  assert.equal(autoRule(rules.info, st as never, 2030), 'jlu-2016');
  const st2 = { 'jlu-2016': 'unverified', 'jlu-new': 'unverified', reported: 'verified' } as const;
  assert.deepEqual([autoRule(configured.info, st2, 2025), autoRule(configured.info, st2, 2024), autoRule(configured.info, st2, null)], ['jlu-new', 'jlu-2016', 'jlu-2016']);
  assert.deepEqual([2025, 2024, null].map(c => configured.effective('auto', c)), ['jlu-new', 'jlu-2016', 'jlu-2016'], '与核心 effective(auto) 一致');
  assert.equal(cohortText({ from: 2020, to: 2024 }), '2020–2024 级');
  assert.equal(cohortText(null), null);
});

test('selectedBy 与核心一致（覆盖项 / 旧键 / 内置基础方案）', () => {
  const r = rng(11);
  for (let k = 0; k < 20; k++) {
    const g = randomGrades(r, 50);
    const overrides: Record<string, boolean> = {};
    for (const x of g) { const p = r(); if (p < 0.2) overrides[x.key] = r() < 0.5; else if (p < 0.3) overrides[x.legacyKey] = r() < 0.5; }
    for (const base of [null, 'postgraduate', 'scholarship', 'comprehensive'] as const) {
      const s: Scheme = { id: 'x', name: 'x', base, overrides, builtin: false };
      for (const x of g) assert.equal(selectedBy(s, x), coreSelectedBy(s, x));
    }
  }
});

test('差分：即时预览 previewTotals 与核心 computeGrades 完全一致（5 个种子 × 30 组 × 3 规则 × 学期筛选）', () => {
  for (const seed of [1, 2, 3, 99, 2026]) {
    const r = rng(seed);
    for (let k = 0; k < 30; k++) {
      const g = randomGrades(r, 1 + Math.floor(r() * 80));
      const rules = createGradeRules(r() < 0.5 ? undefined : { cohorts: { from: 2025 }, scores: [[90, 4], [85, 3.7], [80, 3.3], [60, 1]], levels: { 优秀: 4, 良好: 3.5 } });
      const cohort = r() < 0.5 ? 2024 : 2025;
      const selected = new Set(g.filter(() => r() < 0.7).map(x => x.key));
      const scheme: Scheme = { id: 'p', name: 'p', base: null, overrides: Object.fromEntries([...selected].map(key => [key, true])), builtin: false };
      const terms = r() < 0.5 ? undefined : [g[0]!.term];
      for (const rule of ['jlu-2016', 'jlu-new', 'reported'] as GpaRuleId[]) {
        const core = computeGrades(g, scheme, rule, rules, cohort, terms);
        const mine = previewTotals(g, selected, rule, (x, rr) => rules.pointOf(x, rr, cohort), terms);
        const { warnings: _w, rule: _r, scheme: _s, terms: _t, ...rest } = core;
        assert.deepEqual(mine, rest, `seed ${seed}#${k} ${rule}`);
      }
    }
  }
});

test('内置方案下的排除原因分组', () => {
  const g = makeGrades([
    { term: 't', name: '军事理论', credit: 2, scoreText: '通过', nature: '必修' }, { term: 't', name: '形势与政策', credit: 0, scoreText: '通过', nature: '必修' },
    { term: 't', name: '社会实践', credit: 2, scoreText: '缓考', nature: '必修' }, { term: 't', name: '图形学', credit: 3, scoreText: '83', nature: '限选' },
  ]);
  const rules = createGradeRules();
  const all = computeGrades(g, builtinSchemes.find(s => s.id === 'comprehensive')!, 'jlu-2016', rules, 2024);
  assert.deepEqual(excludedGroups(all).map(x => [x.reason, x.keys.length]), [['pass-fail', 1], ['zero-credit', 1], ['unparseable', 1]]);
  const pg = computeGrades(g, builtinSchemes.find(s => s.id === 'postgraduate')!, 'jlu-2016', rules, 2024);
  assert.deepEqual(excludedGroups(pg).map(x => [x.reason, x.keys.length]), [['not-selected', 2], ['zero-credit', 1], ['unparseable', 1]], '保研方案：限选与军事理论未选');
});

test('两规则逐课差异只列参与计算且绩点不同的课', () => {
  const g = makeGrades([
    { term: 't', name: 'a', credit: 3, scoreText: '85', reportedPoint: 3.5 }, { term: 't', name: 'b', credit: 3, scoreText: '85', reportedPoint: 3.7 },
    { term: 't', name: 'c', credit: 0, scoreText: '70', reportedPoint: 4 }, { term: 't', name: 'd', credit: 2, scoreText: '通过' },
  ]);
  const rules = createGradeRules();
  const d = ruleDiff(g, (x, r) => rules.pointOf(x, r, 2024), 'jlu-2016', 'reported');
  assert.deepEqual(d.map(x => [x.grade.name, x.a, x.b]), [['b', 3.5, 3.7]]);
});

test('数字格式、差值、银行家舍入、方案名', () => {
  assert.deepEqual([fmtPoint(4), fmtPoint(3.7), fmtPoint(2.55), fmtPoint(null)], ['4.0', '3.7', '2.55', '—']);
  assert.deepEqual([delta(3.5, 3.546, 3), delta(3.5, 3.5, 3), delta(3.6, 3.5, 3), delta(null, 3, 3)], ['+0.046', '±0', '−0.100', null]);
  assert.equal(roundEven(2.0625, 3), 2.062);
  assert.equal(roundEven(2.1875, 3), 2.188);
  assert.equal(schemeNameError('  '), '请输入方案名');
  assert.match(schemeNameError('comprehensive')!, /内置/);
  assert.match(schemeNameError('__all__')!, /内置/);
  assert.equal(schemeNameError('x'.repeat(41)), '方案名最多 40 个字');
  assert.equal(schemeNameError('保研（含实验）'), null);
});

test('学期走势图 termLine：高的在上、缺绩点处断开、只有一个或全相同时居中', () => {
  const { y, path } = termLine([3.77, 3.37, null, 3.5]);
  assert.ok(y[0]! < y[3]! && y[3]! < y[1]!, '绩点越高位置越靠上');
  assert.equal(y[2], null);
  assert.equal((path.match(/M/g) ?? []).length, 2, '缺一个学期就断成两段');
  for (const v of y) if (v !== null) assert.ok(v > 0 && v < 100, '点不贴边');
  assert.deepEqual(termLine([3.5]).y, [50]);
  assert.deepEqual(termLine([3, 3]).y, [50, 50]);
  assert.deepEqual(termLine([null]), { y: [null], path: '' });
});
