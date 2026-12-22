// 成绩页纯逻辑：学期标签与排序、筛选分组、排除原因文案、规则状态（未核实 / 未启用）、自定义方案的
// 即时预览汇总（与核心 computeGrades 同口径，单测做差分对照）、两种规则逐课差异。
import type { BuiltinSchemeId, GpaRuleId, GpaRuleInfo, Grade, GradeTotals, Scheme } from '../../types.ts';
import { natureCategory } from '../../../../core/src/grades/index.ts';

const TERM = /^(\d{4})-(\d{4})-(\d)$/;
const NTH = ['', '第一学期', '第二学期', '第三学期（夏季）'];
/** '2025-2026-1' → '2025–2026 第一学期'；short → '25–26 第一学期'。认不出的原样返回，空 → '未标注学期'。 */
export function termLabel(term: string, short = false): string {
  const m = TERM.exec(term.trim());
  if (!m) return term.trim() || '未标注学期';
  const [, a, b, n] = m as unknown as [string, string, string, string];
  const nth = NTH[+n] ?? `第 ${n} 学期`;
  return short ? `${a.slice(2)}–${b.slice(2)} ${nth.replace('（夏季）', '')}` : `${a}–${b} ${nth}`;
}
/** 学期走势图：把各学期绩点换成图上的纵向位置（0 = 顶，100 = 底）与折线路径。折线看的是变化，纵轴不从 0 起，按数据范围上下留白；中间缺绩点的学期处断开。 */
export function termLine(values: readonly (number | null)[]): { y: (number | null)[]; path: string } {
  const vs = values.filter((v): v is number => v !== null);
  if (!vs.length) return { y: values.map(() => null), path: '' };
  const lo = Math.min(...vs), hi = Math.max(...vs), pad = Math.max(0.1, (hi - lo) * 0.12), span = hi - lo + 2 * pad;
  const y = values.map(v => (v === null ? null : Math.round(1000 * (1 - (v - lo + pad) / span)) / 10));
  const path = y.map((v, i) => (v === null ? '' : (i && y[i - 1] !== null ? 'L' : 'M') + Math.round((1000 * (i + 0.5)) / values.length) / 10 + ' ' + v)).join('');
  return { y, path };
}
/** 图上的短标签：'2025-2026-1' → '25秋'、'-2' → '26春'、'-3' → '26夏'。认不出的取末 4 个字。 */
export function termTick(term: string): string {
  const m = TERM.exec(term.trim());
  return m ? (m[3] === '1' ? m[1]!.slice(2) + '秋' : m[2]!.slice(2) + (m[3] === '2' ? '春' : '夏')) : term.trim().slice(-4) || '未标';
}
/** 新学期在前；认不出的学期按字符串倒序排在后面。 */
export function sortTerms(terms: Iterable<string>): string[] {
  return [...new Set(terms)].sort((x, y) => {
    const a = TERM.test(x), b = TERM.test(y);
    // 不用 localeCompare：首次调用要初始化 ICU 排序器（4× 降速下约 20 ms），学期号是 ASCII，直接按码点比较
    return a !== b ? (a ? -1 : 1) : x < y ? 1 : x > y ? -1 : 0;
  });
}

export interface TermGroup { term: string; items: Grade[] }
/** 按学期分组（学期新→旧，组内保持教务原顺序）。 */
export function groupByTerm(grades: readonly Grade[]): TermGroup[] {
  const map = new Map<string, Grade[]>();
  for (const g of grades) { const l = map.get(g.term); if (l) l.push(g); else map.set(g.term, [g]); }
  return sortTerms(map.keys()).map(term => ({ term, items: map.get(term)! }));
}

/** 搜索：课程名 / 课程号 / 性质 / 成绩文本，忽略大小写与全半角空白。 */
export function matches(g: Grade, q: string): boolean {
  const k = q.trim().toLowerCase();
  if (!k) return true;
  return [g.name, g.code ?? '', g.nature, g.scoreText].some(s => s.toLowerCase().normalize('NFKC').includes(k.normalize('NFKC')));
}
export function filterGrades(grades: readonly Grade[], term: string, q: string): Grade[] {
  return grades.filter(g => (term === 'all' || g.term === term) && matches(g, q));
}

export type ExcludeReason = GradeTotals['excluded'][number]['reason'];
export const REASON: Record<ExcludeReason, string> = {
  'pass-fail': '通过制，不计入绩点和加权',
  'zero-credit': '0 学分，不参与计算',
  unparseable: '成绩不是分数，不计入加权均分',
  'not-selected': '当前方案未选这门课',
};
/** 排除原因分组（同一门课在 unparseable 时可能仍计入绩点，单独说明）。 */
export function excludedGroups(t: Pick<GradeTotals, 'excluded'>): { reason: ExcludeReason; keys: string[] }[] {
  const order: ExcludeReason[] = ['not-selected', 'pass-fail', 'zero-credit', 'unparseable'];
  return order.map(reason => ({ reason, keys: t.excluded.filter(e => e.reason === reason).map(e => e.key) })).filter(x => x.keys.length);
}

/** 必修课（「只选必修」，UI8-3）：按课程性质归类（与核心内置方案同一个 natureCategory）；教务成绩的 category 是课程类别（理论课 / 实验课），不能用。 */
export const isRequired = (g: Grade) => natureCategory(g.nature) === '必修';
export const isFail = (g: Grade) => (g.score !== null && g.score < 60) || /^(?:不及格|不通过|未通过|不合格|fail)$/i.test(g.scoreText.trim());
export const retakeLabel = (g: Grade) => (g.retake === 'failed-retake' ? '不及格重修' : g.retake === 'voluntary-retake' ? '主动重修' : null);

export type RuleState = 'verified' | 'unverified' | 'disabled';
/**
 * 规则状态。api.ts 的 GpaRuleInfo 没有 enabled 字段（见契约变更请求），这里按两条判定"未启用"：
 * 说明文案写明待细则/未启用；或有可换算的成绩但这条规则一门都换算不出来。
 */
export function ruleState(info: GpaRuleInfo, grades: readonly Grade[], pointOf: (g: Grade, r: GpaRuleId) => number | null): RuleState {
  if (/暂未启用|未启用|停用|待.{0,6}细则/.test(info.summary)) return 'disabled';
  const probe = grades.filter(g => !g.passFail && g.score !== null).slice(0, 40);
  if (probe.length && probe.every(g => pointOf(g, info.id) === null)) return 'disabled';
  return info.verified ? 'verified' : 'unverified';
}
/** 「自动」会选哪条规则：与核心 cohortRule 同口径——新版启用且入学年级落在它的适用范围内才用新版，否则旧版。 */
export function autoRule(infos: readonly GpaRuleInfo[], states: Readonly<Record<GpaRuleId, RuleState>>, cohort: number | null): GpaRuleId {
  const nw = infos.find(i => i.id === 'jlu-new');
  const r = nw?.cohorts;
  return nw && states['jlu-new'] !== 'disabled' && r && cohort !== null && cohort >= (r.from ?? -Infinity) && cohort <= (r.to ?? Infinity) ? 'jlu-new' : 'jlu-2016';
}
export function cohortText(c: GpaRuleInfo['cohorts']): string | null {
  if (!c || (c.from === undefined && c.to === undefined)) return null;
  if (c.from !== undefined && c.to !== undefined) return c.from === c.to ? `${c.from} 级` : `${c.from}–${c.to} 级`;
  return c.from !== undefined ? `${c.from} 级及以后` : `${c.to} 级及以前`;
}

/** 方案是否选中这门课：与核心 selectedBy 同口径（覆盖项 → 旧键 → 内置基础方案）。 */
export function selectedBy(s: Pick<Scheme, 'base' | 'overrides'>, g: Grade): boolean {
  const o = s.overrides;
  if (Object.hasOwn(o, g.key)) return o[g.key]!;
  if (Object.hasOwn(o, g.legacyKey)) return o[g.legacyKey]!;
  return !!s.base && g.builtin[s.base];
}

/** 与核心一致的"银行家"舍入（二进制恰好在一半时取偶）。 */
export function roundEven(value: number, digits: number): number {
  const scaled = value * 2 ** (digits + 1);
  if (Number.isInteger(scaled) && scaled % 2) { const scale = 10 ** digits, floor = Math.floor(value * scale); return (floor + floor % 2) / scale; }
  return Number(value.toFixed(digits));
}

export type Preview = Pick<GradeTotals, 'credits' | 'courses' | 'weightedScore' | 'gpa' | 'excluded' | 'estimatedPoints'>;
/**
 * 编辑自定义方案时的即时预览（还没保存，核心 compute 只接受已保存的方案 id，见契约变更请求）。
 * 口径逐行对应核心 computeGrades；test/unit/grades.test.ts 用随机数据与核心做差分对照。
 */
export function previewTotals(grades: readonly Grade[], selected: ReadonlySet<string>, rule: GpaRuleId, pointOf: (g: Grade, r: GpaRuleId) => number | null, terms?: readonly string[]): Preview {
  const termSet = terms && new Set(terms);
  const excluded: Preview['excluded'] = [];
  let credits = 0, courses = 0, scoreCredits = 0, pointsCredits = 0, weighted = 0, points = 0, estimatedPoints = 0;
  for (const g of grades) {
    if (termSet && !termSet.has(g.term)) continue;
    const reason = g.credit <= 0 ? 'zero-credit' : !selected.has(g.key) ? 'not-selected' : g.passFail && !(rule === 'jlu-2016' && g.scoreText.trim() === '不通过') ? 'pass-fail' : null;
    if (reason) { excluded.push({ key: g.key, reason }); continue; }
    const p = pointOf(g, rule);
    if (g.score === null) excluded.push({ key: g.key, reason: 'unparseable' });
    if (g.score === null && p === null) continue;
    credits += g.credit; courses++;
    if (g.score !== null) { scoreCredits += g.credit; weighted += g.score * g.credit; }
    if (p !== null) { pointsCredits += g.credit; points += p * g.credit; if (rule !== 'reported' || g.reportedPoint === null) estimatedPoints++; }
  }
  return {
    credits, courses, excluded, estimatedPoints,
    weightedScore: scoreCredits ? Math.round(100 * weighted / scoreCredits) / 100 : null,
    gpa: pointsCredits ? roundEven(points / pointsCredits, 3) : null,
  };
}

export interface PointDiff { grade: Grade; a: number | null; b: number | null }
/** 两条规则下单科绩点不同的课程（只看会参与计算的课：有学分、非通过制）。 */
export function ruleDiff(grades: readonly Grade[], pointOf: (g: Grade, r: GpaRuleId) => number | null, a: GpaRuleId, b: GpaRuleId): PointDiff[] {
  const out: PointDiff[] = [];
  for (const g of grades) {
    if (g.credit <= 0 || g.passFail) continue;
    const pa = pointOf(g, a), pb = pointOf(g, b);
    if (pa === pb || (pa !== null && pb !== null && Math.abs(pa - pb) < 1e-9)) continue;
    out.push({ grade: g, a: pa, b: pb });
  }
  return out;
}

export const fmtGpa = (n: number | null) => (n === null ? '—' : n.toFixed(3));
export const fmtScore = (n: number | null) => (n === null ? '—' : n.toFixed(2));
export const fmtPoint = (n: number | null) => (n === null ? '—' : Number.isInteger(n * 10) ? n.toFixed(1) : n.toFixed(2));
export const fmtCredit = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
/** 两个数的差（带正负号），用于规则对比。 */
export function delta(a: number | null, b: number | null, digits: number): string | null {
  if (a === null || b === null) return null;
  const d = roundEven(b - a, digits);
  return d === 0 ? '±0' : (d > 0 ? '+' : '−') + Math.abs(d).toFixed(digits);
}
export const BUILTIN_IDS: BuiltinSchemeId[] = ['postgraduate', 'scholarship', 'comprehensive'];
/** 自定义方案名：与核心 saveScheme 同样的校验（trim、≤ 40 字、不能和内置方案同名）。 */
export function schemeNameError(name: string): string | null {
  const n = name.trim();
  if (!n) return '请输入方案名';
  if (n.length > 40) return '方案名最多 40 个字';
  if ((BUILTIN_IDS as string[]).includes(n) || /^__(?:postgraduate|scholarship|all)__$/.test(n)) return '这个名字是内置方案保留的，请换一个';
  return null;
}
