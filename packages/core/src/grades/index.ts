import { fromEntries } from '../compat.ts';
import type { BuiltinSchemeId, GpaRuleId, GpaRuleInfo, Grade, GradeTotals, Prefs, Scheme, SuperJLU } from '../api.ts';

export type GradeQuery = { scheme: string; rule?: Prefs['gpaRule']; terms?: string[] };
// CLI and MCP can explicitly request auto even when the saved preference is manual.
export type GradeApp = Omit<SuperJLU, 'grades'> & {
  grades: Omit<SuperJLU['grades'], 'compute'> & { compute(opts: GradeQuery): GradeTotals };
};

const levelScores: Record<string, number> = { 优: 95, 优秀: 95, 良: 85, 良好: 85, 中: 75, 中等: 75, 及格: 65, 不及格: 55 };
const legacyScores: Record<string, number> = { 优秀: 95, 良好: 85, 中等: 75, 及格: 65, 不及格: 55, 不通过: 0 };
// Starts of non-ASCII Unicode 17.0.0 decimal digit blocks.
const decimalStarts = [
  0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66,
  0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90,
  0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0, 0xff10,
  0x104a0, 0x10d30, 0x10d40, 0x11066, 0x110f0, 0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0, 0x11650, 0x116c0,
  0x116d0, 0x116da, 0x11730, 0x118e0, 0x11950, 0x11bf0, 0x11c50, 0x11d50, 0x11da0, 0x11de0, 0x11f50, 0x16130,
  0x16a60, 0x16ac0, 0x16b50, 0x16d70, 0x1ccf0, 0x1d7ce, 0x1d7d8, 0x1d7e2, 0x1d7ec, 0x1d7f6, 0x1e140, 0x1e2f0,
  0x1e4f0, 0x1e5f1, 0x1e950, 0x1fbf0,
];
function roundEven(value: number, digits: number): number {
  // A binary float can be exactly halfway at these precisions only at a multiple of 1/8 or 1/16.
  const binaryScale = 2 ** (digits + 1);
  const scaled = value * binaryScale;
  if (Number.isInteger(scaled) && scaled % 2) {
    const scale = 10 ** digits, floor = Math.floor(value * scale);
    return (floor + floor % 2) / scale;
  }
  return Number(value.toFixed(digits));
}
function legacyPoint(label: string): number | null {
  const score = Object.prototype.hasOwnProperty.call(legacyScores, label)
    ? legacyScores[label]! : numericScore(label);
  return score === null ? null : score < 60 ? 0 : score >= 90 ? 4 : roundEven(1 + (score - 60) * 0.1, 2);
}
const passFail = /^(?:通过|不通过|未通过|合格|不合格|pass|fail)$/i;
export const finite = (value: unknown): number | null => {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const scoreLabel = (value: unknown) => String(value ?? '').trim().normalize('NFKC');
function numericScore(value: unknown): number | null {
  const label = scoreLabel(value).replace(/[^\x00-\x7f]/gu, char => {
    const code = char.codePointAt(0)!;
    const first = decimalStarts.find(start => start <= code && code < start + 10);
    return first === undefined ? char : String(code - first);
  });
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*分?$/.test(label)) return null;
  const score = Number(label.replace(/分$/, ''));
  return score >= 0 && score <= 100 ? score : null;
}
export function parseScore(value: unknown): number | null {
  const label = scoreLabel(value);
  return Object.prototype.hasOwnProperty.call(levelScores, label) ? levelScores[label]! : numericScore(label);
}

export function natureCategory(nature: string): string {
  const key = nature.toLowerCase().replace(/\s+/g, '');
  if (/限定(?:性)?选修|限选|^restricted(?:elective)?$/.test(key)) return '限选';
  if (/非必修|选修|任选|^elective$|^optional$/.test(key)) return '选修';
  if (/必修|^required$|^compulsory$|^mandatory$/.test(key)) return '必修';
  return nature;
}

export const builtinSchemes: Scheme[] = ([
  ['postgraduate', '保研加权（不含限选课程）'], ['scholarship', '奖学金加权'], ['comprehensive', '所有课程'],
] as const).map(([id, name]) => ({ id, name, base: id, overrides: {}, builtin: true }));

type RawGrade = Pick<Grade, 'name' | 'credit' | 'scoreText' | 'term'> &
  Partial<Pick<Grade, 'nature' | 'code' | 'category' | 'reportedPoint' | 'retake' | 'passFail'>>;

export function makeGrades(rows: RawGrade[]): Grade[] {
  const occurrences = new Map<string, number>();
  return rows.map(row => {
    const nature = row.nature || '未标注';
    const category = natureCategory(nature);
    const { term, name, credit } = row;
    const signature = JSON.stringify([term, name, nature]);
    const ordinal = (occurrences.get(signature) ?? 0) + 1;
    occurrences.set(signature, ordinal);
    return {
      ...row, nature, category: row.category || category, key: JSON.stringify([term, name, nature, ordinal]),
      legacyKey: `${term}|${name}`, score: parseScore(row.scoreText), reportedPoint: row.reportedPoint ?? null,
      passFail: row.passFail ?? passFail.test(scoreLabel(row.scoreText)),
      builtin: {
        postgraduate: credit > 0 && !['选修', '限选'].includes(category) && !/通用学术英语|体育|军事理论|军事训练/.test(name),
        scholarship: credit > 0 && category === '必修' && !/英语|体育|军事训练/.test(name),
        comprehensive: credit > 0,
      },
    };
  });
}

export interface NewGpaRule {
  cohorts: NonNullable<GpaRuleInfo['cohorts']>;
  scores: ReadonlyArray<readonly [minimum: number, point: number]>;
  levels?: Readonly<Record<string, number>>;
  source?: string;
  verified?: boolean;
}

export function createGradeRules(config?: NewGpaRule) {
  const table = config?.scores.slice().sort((a, b) => b[0] - a[0]);
  const enabled = !!table?.length;
  const info: GpaRuleInfo[] = [
    { id: 'jlu-2016', label: '吉大旧版', summary: '百分制 60 分为 1.0，90 分及以上为 4.0。等级制和重修沿用 SuperJLU v1 算法。', verified: false, cohorts: null },
    { id: 'jlu-new', label: '吉大新版', summary: enabled ? '按配置的等级与分数表换算。' : '待官方细则，暂未启用。', verified: enabled && config?.verified === true, cohorts: config?.cohorts ?? null, source: config?.source },
    { id: 'reported', label: '教务单科绩点', summary: '优先使用教务单科绩点，缺失时按届别规则估算。', verified: true, cohorts: null },
  ];
  function cohortRule(cohort: number | null): GpaRuleId {
    const range = config?.cohorts;
    return enabled && range && cohort !== null && cohort >= (range.from ?? -Infinity) && cohort <= (range.to ?? Infinity) ? 'jlu-new' : 'jlu-2016';
  }
  function effective(preference: Prefs['gpaRule'], cohort: number | null): GpaRuleId {
    return preference === 'auto' || (preference === 'jlu-new' && !enabled) ? cohortRule(cohort) : preference;
  }
  function pointOf(grade: Grade, rule: GpaRuleId, cohort: number | null = null): number | null {
    if (rule === 'jlu-2016') return legacyPoint(grade.scoreText.trim());
    if (grade.passFail) return null;
    if (rule === 'reported') return grade.reportedPoint ?? pointOf(grade, cohortRule(cohort), cohort);
    if (!enabled) return null;
    const label = scoreLabel(grade.scoreText);
    if (Object.hasOwnProperty.call(config?.levels ?? {}, label)) return config!.levels![label]!;
    return grade.score === null ? null : table?.find(([minimum]) => grade.score! >= minimum)?.[1] ?? null;
  }
  return { info, effective, pointOf };
}

const previousKeys = new WeakMap<Grade, string>();
export function fillGradeNatures(grades: Grade[], courses: readonly Pick<Grade, 'name' | 'term' | 'nature' | 'category'>[]): Grade[] {
  if (!courses.length || !grades.some(grade => grade.nature === '未标注')) return grades;
  const byName = new Map<string, typeof courses[number][]>();
  for (const course of courses) {
    const matches = byName.get(course.name);
    if (matches) matches.push(course);
    else byName.set(course.name, [course]);
  }
  const revised = makeGrades(grades.map(grade => {
    if (grade.nature !== '未标注') return grade;
    const matches = byName.get(grade.name)?.filter(course => !course.term || course.term === grade.term) ?? [];
    const labels = new Set(matches.map(course => course.nature || course.category));
    const nature = labels.size === 1 ? labels.values().next().value : undefined;
    return nature ? { ...grade, nature, category: grade.category === '未标注' ? undefined : grade.category } : grade;
  }));
  for (const [i, grade] of revised.entries()) {
    if (grade.key !== grades[i]!.key) previousKeys.set(grade, grades[i]!.key);
  }
  return revised;
}

export function selectedBy(scheme: Scheme, grade: Grade): boolean {
  const { overrides, base } = scheme;
  if (Object.hasOwnProperty.call(overrides, grade.key)) return overrides[grade.key]!;
  const previous = previousKeys.get(grade);
  if (previous && Object.hasOwnProperty.call(overrides, previous)) return overrides[previous]!;
  if (Object.hasOwnProperty.call(overrides, grade.legacyKey)) return overrides[grade.legacyKey]!;
  return !!base && grade.builtin[base];
}

export function restoreSchemes(keys: Record<string, string[]> = {}, rules: Record<string, Pick<Scheme, 'base' | 'overrides'>> = {}): Scheme[] {
  return Array.from(new Set([...Object.keys(keys), ...Object.keys(rules)]), name => {
    const rule = Object.hasOwnProperty.call(rules, name) ? rules[name] : undefined;
    return { id: name, name, builtin: false, base: rule?.base ?? null,
      overrides: rule?.overrides ?? fromEntries((Array.isArray(keys[name]) ? keys[name]! : []).map(key => [key, true])) };
  }).filter(scheme => !builtinSchemes.some(builtin => builtin.id === scheme.id));
}

export function saveScheme(previous: Scheme | undefined, source: Grade[], name: string, base: BuiltinSchemeId | null, keys: string[]): Scheme {
  name = name.trim().slice(0, 40);
  if (!name || /^__(?:postgraduate|scholarship|all)__$/.test(name) || builtinSchemes.some(scheme => scheme.id === name)) {
    throw new Error('请输入有效的自定义方案名');
  }
  const selected = new Set(keys);
  const overrides = new Map<string, boolean>();
  if (previous && previous.base === base) {
    const currentKeys = new Set(source.map(grade => grade.key));
    for (const [key, value] of Object.entries(previous.overrides)) {
      if (!currentKeys.has(key)) overrides.set(key, value);
    }
  }
  for (const grade of source) {
    const include = selected.has(grade.key) || selected.has(grade.legacyKey);
    const prior = previousKeys.get(grade);
    const fallback = (prior ? overrides.get(prior) : undefined) ?? overrides.get(grade.legacyKey) ?? (!!base && grade.builtin[base]);
    if (include !== fallback) overrides.set(grade.key, include);
  }
  return { id: name, name, base, overrides: fromEntries(overrides), builtin: false };
}

export function computeGrades(grades: Grade[], scheme: Scheme, rule: GpaRuleId, rules: ReturnType<typeof createGradeRules>, cohort: number | null, terms?: string[]): GradeTotals {
  const termSet = terms && new Set(terms);
  const excluded: GradeTotals['excluded'] = [];
  let credits = 0, courses = 0, scoreCredits = 0, pointsCredits = 0, weighted = 0, points = 0, estimatedPoints = 0;
  for (const grade of grades) {
    if (termSet && !termSet.has(grade.term)) continue;
    const reason = grade.credit <= 0 ? 'zero-credit' : !selectedBy(scheme, grade) ? 'not-selected' : grade.passFail && !(rule === 'jlu-2016' && grade.scoreText.trim() === '不通过') ? 'pass-fail' : null;
    if (reason) {
      excluded.push({ key: grade.key, reason });
      continue;
    }
    const point = rules.pointOf(grade, rule, cohort);
    if (grade.score === null) excluded.push({ key: grade.key, reason: 'unparseable' });
    if (grade.score === null && point === null) continue;
    credits += grade.credit;
    courses++;
    if (grade.score !== null) {
      scoreCredits += grade.credit;
      weighted += grade.score * grade.credit;
    }
    if (point !== null) {
      pointsCredits += grade.credit;
      points += point * grade.credit;
      if (rule !== 'reported' || grade.reportedPoint === null) estimatedPoints++;
    }
  }
  const warnings: string[] = [];
  if (excluded.some(item => item.reason === 'unparseable')) warnings.push('无法换算的成绩未计入加权分。');
  if (pointsCredits < credits) warnings.push('部分课程缺少可用的绩点。');
  if (rule === 'jlu-new' && !rules.info[1]?.verified) warnings.push(rules.info[1]!.summary);
  if (estimatedPoints && rule === 'reported') warnings.push(`${estimatedPoints} 门课程采用估算绩点。`);
  return {
    rule, scheme: scheme.id, terms: terms ?? 'all', credits, courses,
    weightedScore: scoreCredits ? Math.round(100 * weighted / scoreCredits) / 100 : null,
    gpa: pointsCredits ? roundEven(points / pointsCredits, 3) : null, excluded, estimatedPoints, warnings,
  };
}
