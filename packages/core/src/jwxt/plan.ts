import { flatMap } from '../compat.ts';
import { finite } from '../grades/index.ts';
import { displayedPlanStatus } from './plan-matching.ts';
import { fields, first, s } from './rows.ts';
import type { Row } from './rows.ts';

export interface PlanCourse {
  code: string; name: string; credit: number; hours: string; nature: string; category: string;
  term: string; examType: string; dept: string; group: string; groupCode: string;
  substituteFrom: string; substituteTo: string; score: string; statusRaw: string; selected: string;
  flagStatus?: ReturnType<typeof displayedPlanStatus>;
}
export interface PlanNode { code: string; name: string; parent: string; required: number | null; earned: number | null; nature: string }
export interface PlanData { courses: PlanCourse[]; nodes: PlanNode[]; fetchedAt: string }
export interface CompletionData {
  plan: string; totalRequired: number; totalEarned: number; groups: PlanNode[]; fetchedAt: string;
}

function planStatus(row: Row) {
  const code = fields(row, 'XDZTDM'), read = fields(row, 'XDZT'), completion = fields(row, 'WCZT', 'TGZT');
  const status = displayedPlanStatus(s(row.XDZTDM_DISPLAY)) ?? displayedPlanStatus(read) ??
    displayedPlanStatus(code) ?? displayedPlanStatus(completion);
  if (status) return status;
  const flags = ['SFTG', 'SFWC', 'SFXD'].map(field => fields(row, field));
  for (const flag of flags) {
    const text = displayedPlanStatus(flag);
    if (flag !== '是' && text && text !== '未修') return text;
  }
  // core-B28：没有配套展示文字的 XDZT=1 按成绩及选课判断。
  const raw = code || read || completion || flags.find(Boolean);
  return raw === '是' || raw === '1' && (code !== '' || read !== '1') ? '已修' : '';
}

export function normalizePlan(rows: Row[]): PlanCourse[] {
  const known = new Set<string>();
  return flatMap(rows, row => {
    const code = first(row, 'KCH', 'KCDM') || fields(row, 'KCH', 'KCDM');
    const name = fields(row, 'KCM', 'KCMC'), groupCode = fields(row, 'KZH', 'KZDM');
    if (!code && !name) return [];
    const group = fields(row, 'KZM', 'KZMC');
    const key = JSON.stringify([code || name, groupCode || group]);
    if (known.has(key)) return [];
    known.add(key);
    return [{ code, name, groupCode, credit: finite(fields(row, 'XF', 'KCXF')) ?? 0,
      hours: fields(row, 'XS', 'ZXS', 'KCZXS'), nature: fields(row, 'KCXZDM', 'KCXZ'), category: fields(row, 'KCLBDM', 'KCLB'),
      term: fields(row, 'XNXQDM', 'XNXQ', 'JYXDXQ', 'XDXQ', 'JYXDXNXQ', 'KKXQ'), examType: fields(row, 'KSLXDM', 'KSLX'),
      dept: fields(row, 'KKDWDM', 'KKYXDM', 'KKDW'), group, score: fields(row, 'ZCJ', 'CJ', 'XSZCJMC', 'ZZCJ', 'ZSCJ'),
      selected: fields(row, 'SFXK'), substituteFrom: first(row, 'RDKCH') || fields(row, 'RDKCH'),
      substituteTo: first(row, 'TDKCH') || fields(row, 'TDKCH'),
      statusRaw: planStatus(row) }];
  });
}

export function planNodes(rows: Row[]): PlanNode[] {
  const known = new Set<string>();
  return flatMap(rows, row => {
    const code = s(row.KZH);
    if (!code || known.has(code)) return [];
    known.add(code);
    return [{ code, name: first(row, 'KZM', 'KZMC', 'KCXZDM_DISPLAY') || code,
      parent: first(row, 'FKZH', 'SJKZH', 'FKZDM'), required: finite(first(row, 'YQXF', 'ZSYQXF', 'XF')),
      earned: finite(first(row, 'WCXF', 'YHXF')), nature: fields(row, 'KCXZDM') }];
  });
}

export function parseCompletion(summary: Row, plan: Row, groups: Row[], fetchedAt: string): CompletionData {
  const nodes = planNodes(groups);
  nodes.sort((a, b) => {
    const gap = (node: PlanNode) => Math.max(0, (node.required ?? 0) - (node.earned ?? 0));
    return gap(b) - gap(a);
  });
  return { plan: first(summary, 'PYFAMC') || first(plan, 'PYFAMC'),
    totalRequired: finite(s(summary.YQXF)) ?? finite(s(plan.ZSYQXF)) ?? 0,
    totalEarned: finite(s(summary.WCXF)) ?? finite(s(plan.YWCXF)) ?? 0, fetchedAt, groups: nodes };
}

export { renderCompletion, selectPlanCourses } from './plan-view.ts';
