import type { CourseSlot, OverlayOp } from '../api.ts';
import { flatMap, fromEntries } from '../compat.ts';
import type { SavedState } from '../state.ts';
import { carryOccurrences, type TimetableSlot } from './index.ts';
import {
  applyOverlay, datesEqual, decodeOp, fromLegacy, keyFor, legacySources, matchingTargets,
  targetPattern, termOverlay, toLegacy, uniqueWeeks, type LegacyCourse, type LegacyOp,
} from './overlay.ts';

const str = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function checked(course: LegacyCourse, inherited?: LegacyCourse): LegacyCourse {
  const name = inherited?.name === course.name ? course.name : str(course.name, 60);
  if (!name) throw new Error('课程名不能为空');
  const { weekday, start, end } = course;
  if (![weekday, start, end].every(Number.isInteger) || weekday < 1 || weekday > 7 || start < 1 || end < start || end > 20) {
    throw new Error('星期或节次超出范围');
  }
  const weeks = uniqueWeeks(course.weeks);
  if (!weeks.length) throw new Error('请至少选择一周');
  return { ...course, name, weeks, teacher: inherited?.teacher === course.teacher ? course.teacher : str(course.teacher, 40),
    location: inherited?.location === course.location ? course.location : str(course.location, 60) || '待定' };
}

type OverlayChange = Exclude<OverlayOp, { op: 'undo' | 'reset' | 'add' }> |
  (Extract<OverlayOp, { op: 'add' }> & { original?: TimetableSlot });

export function changeOverlay(ops: LegacyOp[], slots: TimetableSlot[], action: OverlayChange, id: string): LegacyOp[] {
  if (action.op === 'add') {
    const { slot, original } = action;
    return [...ops, decodeOp({ id, op: 'add', course: checked(toLegacy(slot), original && toLegacy(original)),
      origins: original && carryOccurrences(original, slot.weeks) })];
  }
  if (action.op === 'ack' || action.op === 'detach' || action.op === 'remove') {
    const item = ops.find(operation => operation.id === action.id);
    if (!item) throw new Error('找不到这条课表修改');
    const updated = action.op === 'remove' ? null : resolveEdit(item, action.op,
      action.op === 'ack' ? applyOverlay(slots, ops.slice(0, ops.indexOf(item))).slots : slots);
    return flatMap(ops, operation => operation !== item ? [operation] : updated ? [updated] : []);
  }
  const slot = slots.find(item => item.id === action.id);
  if (!slot) throw new Error('找不到要修改的课程，请刷新后重试');
  const addition = ops.find(operation => operation.op === 'add' && slot.id === 'user:' + operation.id);
  if (addition?.op === 'add') {
    const course = action.op === 'edit' ? checked({ ...addition.course, ...toLegacy({ ...slot, ...action.patch }) }, addition.course) :
      { ...addition.course, weeks: action.weeks ? slot.weeks.filter(week => !action.weeks!.includes(week)) : [] };
    return flatMap(ops, operation => operation !== addition ? [operation] : course.weeks.length ? [decodeOp({ ...addition, course })] : []);
  }
  const base = { weeks: slot.weeks, location: slot.place, teacher: slot.teacher };
  const jxbid = slot.source === 'school' || legacySources.has(slot) ? slot.classId : undefined;
  const target = { id, target: keyFor(slot), slotId: slot.id, jxbid, base, weeks: null };
  if (action.op === 'hide') {
    const weeks = action.weeks ? uniqueWeeks(action.weeks) : null;
    if (weeks && !weeks.some(week => slot.weeks.includes(week))) throw new Error('所选周次没有这门课');
    return [...ops, decodeOp({ ...target, op: 'hide', weeks })];
  }
  const prior = toLegacy(slot);
  const course = checked(toLegacy({ ...slot, ...action.patch }), prior);
  if (!datesEqual(slot.weeks, course.weeks)) {
    return [...ops, decodeOp({ ...target, op: 'hide' }),
      decodeOp({ id: `${id}a`, op: 'add', course, origins: carryOccurrences(slot, course.weeks) })];
  }
  const set = fromEntries(Object.entries(course).filter(([key, value]) => key !== 'weeks' && prior[key as keyof LegacyCourse] !== value));
  if (!Object.keys(set).length) throw new Error('没有要修改的内容');
  return [...ops, decodeOp({ ...target, op: 'edit', set })];
}

function resolveEdit(item: LegacyOp, action: 'ack' | 'detach', slots: TimetableSlot[]): LegacyOp | null {
  if (item.op === 'add') throw new Error('此操作适用于教务课表修改');
  if (action === 'ack') {
    const [current] = matchingTargets(slots, item);
    return current ? { ...item, quiet: undefined, base: { weeks: current.weeks, location: current.place, teacher: current.teacher } }
      : { ...item, quiet: true };
  }
  if (item.op === 'hide' || !item.base) return null;
  const match = targetPattern.exec(item.target)!;
  const original = { name: item.target.slice(0, match.index), weekday: Number(match[1]) as CourseSlot['weekday'],
    start: Number(match[2]), end: Number(match[3]), ...item.base };
  const course = checked({ ...original, ...fromEntries(Object.entries(item.set).filter(([, v]) => v !== undefined)),
    weeks: item.weeks ?? original.weeks }, original);
  return decodeOp({ op: 'add', id: item.id, course,
    origins: carryOccurrences(fromLegacy(original, item.id), course.weeks) });
}

export function editOverlay(record: SavedState, term: string, base: TimetableSlot[], op: OverlayOp, id: string) {
  const before = record.overlay;
  if (op.op === 'undo') {
    if (record.overlayUndo?.term !== term) throw new Error('没有可以撤销的课表修改');
    record.overlay = record.overlayUndo.before;
    record.overlayUndo = undefined;
    return record;
  }
  const current = termOverlay(before, term);
  const visible = op.op === 'ack' ? base : applyOverlay(base, current).slots;
  let list: ReturnType<typeof changeOverlay>;
  if (op.op === 'reset') {
    list = [];
    record.edited = [...new Set([...record.edited ?? [], 'overlay:' + term])];
  } else if (op.op === 'edit' && 'week' in op && typeof op.week === 'number') {
    const { week } = op;
    const slot = visible.find(item => item.id === op.id && item.weeks.includes(week));
    if (!slot) throw new Error('所选周次没有这门课');
    const hidden = changeOverlay(current, visible, { op: 'hide', id: op.id, weeks: [week] }, id);
    list = changeOverlay(hidden, visible, { op: 'add', slot: { ...slot, ...op.patch, weeks: [week] }, original: slot }, id + 'a');
  } else list = changeOverlay(current, visible, op, id);
  record.overlay = { version: 2, terms: { ...before.terms, [term]: list } };
  record.overlayUndo = { term, before };
  return record;
}
