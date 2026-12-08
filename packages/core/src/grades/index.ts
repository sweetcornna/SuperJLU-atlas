import type { BuiltinSchemeId, GpaRuleId, GpaRuleInfo, Grade, GradeTotals, Prefs, Scheme } from '../api.ts';

const levelScores: Record<string, number> = { 优: 95, 优秀: 95, 良: 85, 良好: 85, 中: 75, 中等: 75, 及格: 65, 不及格: 55 };
const levelPoints: Record<string, number> = { 优: 4, 优秀: 4, 良: 3.7, 良好: 3.7, 中: 2.7, 中等: 2.7, 及格: 1.3, 不及格: 0 };
const passFail = /^(?:通过|不通过|未通过|合格|不合格|pass|fail)$/i;
export const finite = (value: unknown): number | null => {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const scoreLabel = (value: unknown) => String(value ?? '').trim().normalize('NFKC');
export function parseScore(value: unknown): number | null {
  const label = scoreLabel(value);
  if (Object.hasOwnProperty.call(levelScores, label)) return levelScores[label]!;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*分?$/.test(label)) return null;
  const score = Number(label.replace(/分$/, ''));
  return score >= 0 && score <= 100 ? score : null;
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
    { id: 'jlu-2016', label: '吉大旧版', summary: '百分制 60 分为 1.0，90 分及以上为 4.0。等级制单独换算，重修扣减待核实。', verified: false, cohorts: null },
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
    if (grade.passFail) return null;
    if (rule === 'reported') return grade.reportedPoint ?? pointOf(grade, cohortRule(cohort), cohort);
    if (rule === 'jlu-new' && !enabled) return null;
    const label = scoreLabel(grade.scoreText);
    if (rule === 'jlu-new') {
      if (Object.hasOwnProperty.call(config?.levels ?? {}, label)) return config!.levels![label]!;
      return grade.score === null ? null : table?.find(([minimum]) => grade.score! >= minimum)?.[1] ?? null;
    }
    const point = Object.hasOwnProperty.call(levelPoints, label) ? levelPoints[label] :
      grade.score === null ? null : grade.score < 60 ? 0 : Math.min(4, Math.round((1 + (grade.score - 60) * 0.1) * 100) / 100);
    return point && grade.retake === 'failed-retake' ? Math.max(0.5, Math.round((point - 0.5) * 100) / 100) : point ?? null;
  }
  return { info, effective, pointOf };
}

export function selectedBy(scheme: Scheme, grade: Grade): boolean {
  const { overrides, base } = scheme;
  if (Object.hasOwnProperty.call(overrides, grade.key)) return overrides[grade.key]!;
  if (Object.hasOwnProperty.call(overrides, grade.legacyKey)) return overrides[grade.legacyKey]!;
  return !!base && grade.builtin[base];
}

export function restoreSchemes(keys: Record<string, string[]> = {}, rules: Record<string, Pick<Scheme, 'base' | 'overrides'>> = {}): Scheme[] {
  return Array.from(new Set([...Object.keys(keys), ...Object.keys(rules)]), name => {
    const rule = Object.hasOwnProperty.call(rules, name) ? rules[name] : undefined;
    return { id: name, name, builtin: false, base: rule?.base ?? null,
      overrides: rule?.overrides ?? Object.fromEntries((Array.isArray(keys[name]) ? keys[name]! : []).map(key => [key, true])) };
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
    const currentKeys = new Set(source.flatMap(grade => [grade.key, grade.legacyKey]));
    for (const [key, value] of Object.entries(previous.overrides)) {
      if (!currentKeys.has(key)) overrides.set(key, value);
    }
  }
  for (const grade of source) {
    const include = selected.has(grade.key) || selected.has(grade.legacyKey);
    if (include !== (!!base && grade.builtin[base])) overrides.set(grade.key, include);
  }
  return { id: name, name, base, overrides: Object.fromEntries(overrides), builtin: false };
}

export function computeGrades(grades: Grade[], scheme: Scheme, rule: GpaRuleId, rules: ReturnType<typeof createGradeRules>, cohort: number | null, terms?: string[]): GradeTotals {
  const termSet = terms && new Set(terms);
  const excluded: GradeTotals['excluded'] = [];
  let credits = 0, courses = 0, scoreCredits = 0, pointsCredits = 0, weighted = 0, points = 0, estimatedPoints = 0;
  for (const grade of grades) {
    if (termSet && !termSet.has(grade.term)) continue;
    const reason = grade.credit <= 0 ? 'zero-credit' : !selectedBy(scheme, grade) ? 'not-selected' : grade.passFail ? 'pass-fail' : null;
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
    gpa: pointsCredits ? Math.round(1000 * points / pointsCredits) / 1000 : null, excluded, estimatedPoints, warnings,
  };
}
