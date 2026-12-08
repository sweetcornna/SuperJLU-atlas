import type { Completion, CompletionGroup, Exam, SuperJLU } from '../api.ts';
import { flag, integer, shape, ToolError } from './schema.ts';
import type { Fields } from './schema.ts';

export const str = { type: 'string' };
export const num = { type: 'number' };
export const int = { type: 'integer' };
export const bool = { type: 'boolean' };
export const nil = { type: 'null' };
export const either = (...anyOf: Fields[]) => ({ anyOf });
export const array = (items: Fields) => ({ type: 'array', items });

const pageSize = 50;
const rowBudget = 16_384;

export const paging = {
  offset: integer('从第几条开始，首条为 0', 0, 0, Number.MAX_SAFE_INTEGER),
  limit: integer('每页最多几条，默认 20，最大 50', 20, 1, pageSize),
};

export const past = flag('包含已结束及尚未安排时间的考试');

export function pageOf(item: Fields, extra: Fields = {}) {
  return shape({ ...extra, items: { ...array(item), maxItems: pageSize }, total: int, nextOffset: either(int, nil) });
}

export function sliceText(text: string, start: number, length: number) {
  const end = Math.min(start + length, text.length);
  const last = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  const splitsPair = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return text.slice(start, splitsPair ? end - 1 : end);
}

function clipFields(value: unknown): unknown {
  if (typeof value === 'string') return sliceText(value, 0, 1024);
  if (Array.isArray(value)) return value.map(clipFields);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, clipFields(field)]));
  }
  return value;
}

export function page<T>(rows: readonly T[], { offset = 0, limit = 20 }: { offset?: number; limit?: number } = {}) {
  const items: T[] = [];
  let size = 0;
  for (const row of rows.slice(offset, offset + limit)) {
    const item = clipFields(row) as T;
    size += JSON.stringify(item).length + 1;
    if (items.length && size > rowBudget) break;
    items.push(item);
  }
  const next = offset + items.length;
  return { items, total: rows.length, nextOffset: next < rows.length ? next : null };
}

export function shanghaiDate() {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function dateValue(value: string): number {
  const ms = Date.parse(value);
  if (!/^\d{4}-\d\d-\d\d$/.test(value) || !Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new ToolError('日期须为有效的 YYYY-MM-DD。');
  }
  return ms;
}

export function dateForWeek(app: SuperJLU, week: number, weekday: number) {
  const start = app.state.get().calendar?.termStart;
  if (!start) throw new ToolError('缺少开学周一，请先同步或设置校历。');
  return new Date(dateValue(start) + ((week - 1) * 7 + weekday - 1) * 86_400_000).toISOString().slice(0, 10);
}

export function periodRange(value: string): [number, number] {
  const match = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(value);
  const first = Number(match?.[1]), last = Number(match?.[2] ?? match?.[1]);
  if (!match || first < 1 || last < first || last > 14) throw new ToolError('节次应为 1 到 14，如 3-4。');
  return [first, last];
}

function examTime(exam: Exam, value: string | null) {
  if (!value) return NaN;
  const local = value.includes('T') ? value : `${exam.date}T${value}`;
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(local) ? local : local + '+08:00');
}

export function examRows(exams: Exam[], includePast: boolean) {
  const now = Date.now();
  return exams.map(exam => ({ exam, start: examTime(exam, exam.start), end: examTime(exam, exam.end) }))
    .filter(({ start, end }) => includePast || (Number.isFinite(end) ? end : start) >= now)
    .sort((a, b) => (Number.isFinite(a.start) ? a.start : Infinity) - (Number.isFinite(b.start) ? b.start : Infinity))
    .map(({ exam, start, end }) => {
      const minutesUntil = Number.isFinite(start) && start >= now ? Math.ceil((start - now) / 60_000) : null;
      const status = !Number.isFinite(start) ? 'unscheduled' : start > now ? 'upcoming' : end > now ? 'ongoing' : 'finished';
      const countdown = minutesUntil !== null
        ? `${Math.floor(minutesUntil / 1440)} 天 ${Math.floor(minutesUntil / 60) % 24} 小时 ${minutesUntil % 60} 分钟`
        : !Number.isFinite(start) ? '时间待定' : end > now ? '考试进行中' : '已结束';
      return { ...exam, status, minutesUntil, countdown };
    });
}

export function completion(app: SuperJLU) {
  const data = app.state.get().completion;
  if (!data) throw new ToolError('本地暂无学业数据，请先运行 superjlu sync。');
  return data;
}

export function groupsOf(data: Completion) {
  const groups: { group: CompletionGroup; parent: string | null }[] = [];
  const append = (group: CompletionGroup, parent: string | null) => {
    groups.push({ group, parent });
    for (const child of group.children) append(child, group.code);
  };
  for (const group of data.groups) append(group, null);
  return groups;
}
