import type { CourseSlot, OverlayOp } from '../api.ts';
import { carryOccurrences, slotFrom } from './index.ts';
import type { TimetableSlot } from './index.ts';

interface LegacyCourse {
  name: string; teacher: string; location: string;
  weekday: CourseSlot['weekday']; start: number; end: number; weeks: number[];
  jxbid?: string; kch?: string; color?: string; note?: string;
}
interface Target {
  id: string; target: string; weeks: number[] | null; jxbid?: string; quiet?: boolean;
  base?: Pick<LegacyCourse, 'weeks' | 'location' | 'teacher'>;
}
type LegacyOp =
  | { id: string; op: 'add'; course: LegacyCourse; origins?: TimetableSlot['origins'] }
  | (Target & { op: 'hide' })
  | (Target & { op: 'edit'; set: Partial<Omit<LegacyCourse, 'weeks' | 'jxbid' | 'kch'>> });
export interface OverlayDoc { version: 2; terms: Record<string, LegacyOp[]> }

const keyFor = (slot: CourseSlot) => `${slot.name}|${slot.weekday}|${slot.periods.join('-')}`;
const datesEqual = (a: number[], b: number[]) => a.length === b.length && a.every((week, i) => week === b[i]);
const uniqueWeeks = (weeks: number[]) => [...new Set(weeks.filter(week => Number.isInteger(week) && week > 0 && week <= 30))].sort((a, b) => a - b);
const str = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function checked(course: LegacyCourse): LegacyCourse {
  const name = str(course.name, 60);
  if (!name) throw new Error('课程名不能为空');
  const { weekday, start, end } = course;
  if (![weekday, start, end].every(Number.isInteger) || weekday < 1 || weekday > 7 || start < 1 || end < start || end > 20) {
    throw new Error('星期或节次超出范围');
  }
  const weeks = uniqueWeeks(course.weeks);
  if (!weeks.length) throw new Error('请至少选择一周');
  return { ...course, name, weeks, teacher: str(course.teacher, 40), location: str(course.location, 60) || '待定' };
}

function toLegacy(slot: Omit<CourseSlot, 'id' | 'source' | 'color'> & { color?: string }): LegacyCourse {
  return { name: slot.name, teacher: slot.teacher, location: slot.place, weekday: slot.weekday,
    start: slot.periods[0], end: slot.periods[1], weeks: slot.weeks, color: slot.color, note: slot.note };
}

function fromLegacy(course: LegacyCourse, id: string): TimetableSlot {
  return slotFrom({ name: course.name, teacher: course.teacher, place: course.location, weekday: course.weekday,
    periods: [course.start, course.end], weeks: course.weeks, classId: course.jxbid, code: course.kch, id: `user:${id}`,
    source: 'user', color: course.color, note: course.note });
}

export function readOverlay(json: string, term: string): OverlayDoc {
  const input = JSON.parse(json);
  const invalid = () => new Error('这不是 SuperJLU 课表修改备份文件');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  let entries: [string, unknown][];
  if (input.terms && typeof input.terms === 'object' && !Array.isArray(input.terms)) entries = Object.entries(input.terms);
  else if (Array.isArray(input.ops)) entries = [['', input.ops]];
  else throw invalid();
  // v1 appends the operations of the unknown term after explicitly dated operations.
  entries.sort(([a], [b]) => Number(a === '') - Number(b === ''));
  const terms = new Map<string, LegacyOp[]>();
  for (const [id, raw] of entries) {
    const ops = raw && typeof raw === 'object' && 'ops' in raw ? raw.ops : raw;
    if (!Array.isArray(ops)) throw invalid();
    if (!ops.length) continue;
    const key = id || term;
    terms.set(key, [...(terms.get(key) ?? []), ...ops.map((op: LegacyOp & { op: 'add' }) => {
      // v1 exported numeric form fields as numbers. Older hand-edited backups also use strings.
      return op?.op === 'add' && op.course ? { ...op, course: {
        ...op.course, weekday: Number(op.course.weekday), start: Number(op.course.start), end: Number(op.course.end),
        weeks: Array.isArray(op.course.weeks) ? op.course.weeks.map(Number) : [],
      } } : op;
    })] as LegacyOp[]);
  }
  return { version: 2, terms: Object.fromEntries(terms) };
}

export function applyOverlay(base: TimetableSlot[], ops: LegacyOp[]) {
  let slots = base;
  let applied = 0;
  const issues: string[] = [];
  for (const operation of ops) {
    try {
      if (typeof operation.id !== 'string' || !operation.id) throw new Error();
      if (operation.op === 'add') {
        slots = [...slots, { ...fromLegacy(checked(operation.course), operation.id), origins: operation.origins }];
        applied++;
        continue;
      }
      if (operation.op !== 'edit' && operation.op !== 'hide') throw new Error();
      const subset = operation.weeks?.length ? uniqueWeeks(operation.weeks.map(Number)) : null;
      const match = /\|(\d+)\|(\d+)-(\d+)$/.exec(operation.target);
      let hits = 0;
      let changed = false;
      const next = slots.flatMap(slot => {
        const identity = operation.jxbid && slot.classId ? operation.jxbid === slot.classId && match &&
          Number(match[1]) === slot.weekday && Number(match[2]) === slot.periods[0] && Number(match[3]) === slot.periods[1] :
          keyFor(slot) === operation.target;
        const selected = identity ? slot.weeks.filter(week => !subset || subset.includes(week)) : [];
        if (!selected.length) return [slot];
        hits++;
        const saved = operation.base;
        if (saved && (saved.location !== slot.place || saved.teacher !== slot.teacher ||
          (!subset ? !datesEqual(saved.weeks, slot.weeks) : subset.some(week => saved.weeks.includes(week) && !slot.weeks.includes(week))))) changed = true;
        const weeks = slot.weeks.filter(week => !selected.includes(week));
        const unchanged = weeks.length ? [{ ...slot, weeks }] : [];
        if (operation.op === 'hide') return unchanged;
        const row = toLegacy(slot);
        const patch = operation.set;
        const course = checked({
          ...row, name: patch.name ?? row.name, teacher: patch.teacher ?? row.teacher, location: patch.location ?? row.location,
          weekday: Number(patch.weekday ?? row.weekday) as CourseSlot['weekday'], start: Number(patch.start ?? row.start),
          end: Number(patch.end ?? row.end), weeks: selected, color: patch.color ?? row.color, note: patch.note ?? row.note,
        });
        const edited = fromLegacy(course, operation.id);
        return [...unchanged, { ...edited, classId: slot.classId, code: slot.code, adjusted: slot.adjusted, origins: carryOccurrences(slot, course.weeks) }];
      });
      slots = next;
      if (hits) applied++;
      if (!hits && !operation.quiet) issues.push(`${operation.target}：教务课表里已找不到这门课，修改暂未生效`);
      if (changed) issues.push(`${operation.target}：教务更新了这门课，请核对个人修改`);
    } catch {
      issues.push(`${operation?.id ?? '未知修改'}：课表修改的数据有误，已跳过`);
    }
  }
  return { slots, applied, issues };
}

export function changeOverlay(ops: LegacyOp[], slots: TimetableSlot[], action: Exclude<OverlayOp, { op: 'undo' | 'reset' }>, id: string): LegacyOp[] {
  if (action.op === 'add') return [...ops, { id, op: 'add', course: checked(toLegacy(action.slot)) }];
  const slot = slots.find(item => item.id === action.id);
  if (!slot) throw new Error('找不到要修改的课程，请刷新后重试');
  const addition = ops.find(operation => operation.op === 'add' && slot.id === 'user:' + operation.id);
  if (addition?.op === 'add') {
    const course = action.op === 'edit' ? checked({ ...addition.course, ...toLegacy({ ...slot, ...action.patch }) }) :
      { ...addition.course, weeks: action.weeks ? slot.weeks.filter(week => !action.weeks!.includes(week)) : [] };
    return ops.flatMap(operation => operation !== addition ? [operation] : course.weeks.length ? [{ ...addition, course }] : []);
  }
  const base = { weeks: slot.weeks, location: slot.place, teacher: slot.teacher };
  const target = { id, target: keyFor(slot), jxbid: slot.classId, base, weeks: null };
  if (action.op === 'hide') {
    const weeks = action.weeks ? uniqueWeeks(action.weeks) : null;
    if (weeks && !weeks.some(week => slot.weeks.includes(week))) throw new Error('所选周次没有这门课');
    return [...ops, { ...target, op: 'hide', weeks }];
  }
  const course = checked(toLegacy({ ...slot, ...action.patch }));
  if (!datesEqual(slot.weeks, course.weeks)) {
    return [...ops, { ...target, op: 'hide' }, { id: `${id}a`, op: 'add', course, origins: carryOccurrences(slot, course.weeks) }];
  }
  const prior = toLegacy(slot);
  const set = Object.fromEntries(Object.entries(course).filter(([key, value]) => key !== 'weeks' && prior[key as keyof LegacyCourse] !== value));
  if (!Object.keys(set).length) throw new Error('没有要修改的内容');
  return [...ops, { ...target, op: 'edit', set }];
}

export function termOverlay(doc: OverlayDoc, term: string): LegacyOp[] {
  return Object.hasOwnProperty.call(doc.terms, term) ? doc.terms[term]! : [];
}
