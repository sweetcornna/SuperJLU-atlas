import { flatMap, fromEntries } from '../compat.ts';
import type { CourseSlot, OverlayOp } from '../api.ts';
import { carryOccurrences, isCourseColor, schoolSlotBaseId, slotFrom } from './index.ts';
import type { TimetableSlot } from './index.ts';

interface LegacyCourse {
  name: string; teacher: string; location: string;
  weekday: CourseSlot['weekday']; start: number; end: number; weeks: number[];
  jxbid?: string; kch?: string; color?: string; note?: string;
}
interface Target {
  id: string; target: string; weeks: number[] | null; slotId?: string; jxbid?: string; quiet?: boolean;
  base?: Pick<LegacyCourse, 'weeks' | 'location' | 'teacher'>;
}
type LegacyOp =
  | { id: string; op: 'add'; course: LegacyCourse; origins?: TimetableSlot['origins'] }
  | (Target & { op: 'hide' })
  | (Target & { op: 'edit'; set: Partial<Omit<LegacyCourse, 'weeks' | 'jxbid' | 'kch'>> });
export interface OverlayDoc { version: 2; terms: Record<string, LegacyOp[]> }

type Fields = Record<string, unknown>;
const courseFields = ['name', 'teacher', 'location', 'weekday', 'start', 'end', 'color', 'note'];
const targetFields = ['id', 'op', 'target', 'slotId', 'jxbid', 'quiet', 'weeks', 'base'];
const targetPattern = /\|([1-7])\|([1-9]|1\d|20)-([1-9]|1\d|20)$/;
const keyFor = (slot: CourseSlot) => `${slot.name}|${slot.weekday}|${slot.periods.join('-')}`;
const legacySources = new WeakMap<TimetableSlot, { id: string; prefix: string; room: string }>();
const datesEqual = (a: number[], b: number[]) => a.length === b.length && a.every((week, i) => week === b[i]);
const uniqueWeeks = (weeks: number[]) => [...new Set(weeks.filter(week => Number.isInteger(week) && week > 0 && week <= 30))].sort((a, b) => a - b);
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

function toLegacy(slot: Omit<CourseSlot, 'id' | 'source' | 'color'> & { color?: string }): LegacyCourse {
  return { name: slot.name, teacher: slot.teacher, location: slot.place, weekday: slot.weekday,
    start: slot.periods[0], end: slot.periods[1], weeks: slot.weeks, color: slot.color, note: slot.note };
}

function fromLegacy(course: LegacyCourse, id: string): TimetableSlot {
  return slotFrom({ name: course.name, teacher: course.teacher, place: course.location, weekday: course.weekday,
    periods: [course.start, course.end], weeks: course.weeks, classId: course.jxbid, code: course.kch, id: `user:${id}`,
    source: 'user', color: course.color, note: course.note });
}

const isObject = (value: unknown): value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value);

function fields(input: unknown, label: string, keys: string[]): Fields {
  if (!isObject(input)) throw new Error(label + '应为对象');
  if (Object.keys(input).some(key => !keys.includes(key))) throw new Error(label + '含有未知字段');
  return input;
}

function stringField(value: unknown, label: string, max: number, nonempty = false): string {
  if (typeof value !== 'string' || value.length > max || (nonempty && !value.trim())) {
    throw new Error(label + (nonempty ? '须为非空文本' : '须为文本') + '，最多 ' + max + ' 个字符');
  }
  return value;
}

const inRange = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;

function weekField(value: unknown): number[] {
  if (!Array.isArray(value) || !value.length || value.some(week => !inRange(week, 30))) {
    throw new Error('周次须为 1–30 的非空整数列表');
  }
  return uniqueWeeks(value);
}

function editFields(input: Fields, inherited = false) {
  const { name, teacher, location, weekday, start, end, color, note } = input;
  if (weekday !== undefined && !inRange(weekday, 7)) throw new Error('星期须为 1–7 的整数');
  if ([start, end].some(period => period !== undefined && !inRange(period, 20))) throw new Error('节次须为 1–20 的整数');
  if (color !== undefined && !isCourseColor(color)) throw new Error('颜色须为 c0–c11 或核心课程颜色');
  return {
    name: name === undefined ? undefined : stringField(name, '课程名', inherited ? Infinity : 60, true),
    teacher: teacher === undefined ? undefined : stringField(teacher, '教师', inherited ? Infinity : 40),
    location: location === undefined ? undefined : stringField(location, '教室', inherited ? Infinity : 60),
    weekday: weekday as CourseSlot['weekday'] | undefined, start: start as number | undefined, end: end as number | undefined,
    color, note: note === undefined ? undefined : stringField(note, '备注', 512),
  };
}

function decodeOp(input: unknown): LegacyOp {
  if (!isObject(input)) throw new Error('课表修改须为对象');
  const id = stringField(input.id, '修改 ID', 128, true);
  const { op } = input;
  if (op === 'add') {
    fields(input, '新增课程', ['id', 'op', 'course', 'origins']);
    const raw = fields(input.course, '课程', [...courseFields, 'weeks', 'jxbid', 'kch', 'adj', 'istk']);
    const { name, teacher = '', location = '待定', weekday, start, end, color, note } = editFields(raw, input.origins !== undefined);
    if (name === undefined) throw new Error('缺少课程名');
    if (weekday === undefined) throw new Error('缺少星期');
    if (start === undefined || end === undefined || start > end) throw new Error('起止节次有误');
    const jxbid = raw.jxbid === undefined ? undefined : stringField(raw.jxbid, '教学班 ID', 128);
    const kch = raw.kch === undefined ? undefined : stringField(raw.kch, '课程号', 128);
    if (raw.istk !== undefined && typeof raw.istk !== 'boolean') throw new Error('旧版调课标记须为布尔值');
    if (raw.adj !== undefined) stringField(raw.adj, '旧版调课说明', 512);
    let origins: TimetableSlot['origins'];
    if (input.origins !== undefined) {
      if (!isObject(input.origins)) throw new Error('课次来源须为对象');
      origins = {};
      for (const [key, value] of Object.entries(input.origins)) {
        if (!/^(?:[1-9]|[12]\d|30)$/.test(key)) throw new Error('课次来源的周次须为 1–30');
        origins[Number(key)] = stringField(value, '课次来源', 1024, true);
      }
    }
    return { id, op, course: { name, teacher, location, weekday, start, end, weeks: weekField(raw.weeks), color, note, jxbid, kch }, origins };
  }
  if (op !== 'hide' && op !== 'edit') throw new Error('未知的课表修改操作');
  fields(input, '课表修改', op === 'edit' ? [...targetFields, 'set'] : targetFields);
  const target = stringField(input.target, '目标课程', 512, true);
  const match = targetPattern.exec(target);
  if (!match || !match.index || Number(match[2]) > Number(match[3])) throw new Error('目标课程的星期或节次有误');
  const slotId = input.slotId === undefined ? undefined : stringField(input.slotId, '课程位置 ID', Infinity, true);
  const jxbid = input.jxbid === undefined ? undefined : stringField(input.jxbid, '教学班 ID', 128);
  const { quiet } = input;
  if (quiet !== undefined && typeof quiet !== 'boolean') throw new Error('静默标记须为布尔值');
  const weeks = input.weeks === undefined || input.weeks === null ? null : weekField(input.weeks);
  let base: Target['base'];
  if (input.base !== undefined) {
    const raw = fields(input.base, '教务课表原记录', ['weeks', 'location', 'teacher']);
    base = { weeks: weekField(raw.weeks), location: stringField(raw.location, '原教室', Infinity), teacher: stringField(raw.teacher, '原教师', Infinity) };
  }
  const scope = { id, target, slotId, jxbid, quiet, weeks, base };
  if (op === 'hide') return { ...scope, op };
  const raw = fields(input.set, '修改内容', courseFields);
  if (!Object.keys(raw).length) throw new Error('没有要修改的内容');
  const set = editFields(raw);
  if ((set.start ?? Number(match[2])) > (set.end ?? Number(match[3]))) throw new Error('起止节次有误');
  return { ...scope, op, set };
}

function readOps(ops: unknown[], term?: string): LegacyOp[] {
  const result: LegacyOp[] = [];
  for (const [i, op] of ops.entries()) {
    try { result.push(decodeOp(op)); } catch (error) {
      if (term !== undefined && error instanceof Error) throw new Error((term ? '学期 ' + term + '，' : '') + '第 ' + (i + 1) + ' 条课表修改：' + error.message);
      if (term !== undefined) throw error;
    }
  }
  return result;
}

export function cleanSavedOverlay(input: unknown): OverlayDoc {
  const terms = isObject(input) && isObject(input.terms) ? Object.entries(input.terms) : [];
  return { version: 2, terms: fromEntries(flatMap(terms, ([term, ops]) =>
    term.length <= 64 && Array.isArray(ops) ? [[term, readOps(ops)]] : [])) };
}

export function readOverlay(json: string, term: string): OverlayDoc {
  let input: unknown;
  try { input = JSON.parse(json); } catch { throw new Error('课表修改备份文件不是有效的 JSON'); }
  const invalid = () => new Error('这不是 SuperJLU 课表修改备份文件');
  if (!isObject(input) || (input.version !== undefined && input.version !== 1 && input.version !== 2)) throw invalid();
  let entries: [string, unknown][];
  if (isObject(input.terms)) {
    fields(input, '课表备份', ['version', 'terms']);
    entries = Object.entries(input.terms);
  } else if (Array.isArray(input.ops)) {
    fields(input, '课表备份', ['version', 'ops']);
    entries = [['', input.ops]];
  }
  else throw invalid();
  // v1 appends the operations of the unknown term after explicitly dated operations.
  entries.sort(([a], [b]) => Number(a === '') - Number(b === ''));
  const terms = new Map<string, LegacyOp[]>();
  for (const [id, raw] of entries) {
    const ops = isObject(raw) ? fields(raw, '学期备份', ['ops']).ops : raw;
    if (!Array.isArray(ops)) throw invalid();
    if (!ops.length) continue;
    const key = stringField(id || term, '学期', 64);
    terms.set(key, [...(terms.get(key) ?? []), ...readOps(ops, key)]);
  }
  return { version: 2, terms: fromEntries(terms) };
}

export function applyOverlay(base: TimetableSlot[], ops: LegacyOp[]) {
  let slots = base;
  let applied = 0;
  const issues: string[] = [];
  const byId = new Map<string, string[]>();
  const missingCopies = new Set<string>();
  function issue(id: string, message: string) {
    issues.push(message);
    byId.set(id, [...byId.get(id) ?? [], message]);
  }
  for (const operation of ops) {
    try {
      if (typeof operation.id !== 'string' || !operation.id) throw new Error();
      if (operation.op === 'add') {
        // A rescheduled copy stays pending with the paired hide when its original occurrence is gone.
        if (operation.origins && missingCopies.has(operation.id)) continue;
        slots = [...slots, { ...fromLegacy(operation.course, operation.id), origins: operation.origins }];
        applied++;
        continue;
      }
      if (operation.op !== 'edit' && operation.op !== 'hide') throw new Error();
      const subset = operation.weeks?.length ? uniqueWeeks(operation.weeks.map(Number)) : null;
      const targets = matchingTargets(slots, operation);
      let hits = 0;
      let changed = false;
      const next = flatMap(slots, slot => {
        const selected = targets.includes(slot) ? slot.weeks.filter(week => !subset || subset.includes(week)) : [];
        if (!selected.length) return [slot];
        hits++;
        const saved = operation.base;
        if (saved && (saved.location !== slot.place || saved.teacher !== slot.teacher ||
          (!subset ? !datesEqual(saved.weeks, slot.weeks) : subset.some(week => saved.weeks.includes(week) && !slot.weeks.includes(week))))) changed = true;
        const weeks = slot.weeks.filter(week => !selected.includes(week));
        const unchanged: TimetableSlot[] = [];
        const legacy = legacySources.get(slot);
        if (weeks.length) {
          const remainder = { ...slot, weeks };
          if (legacy) legacySources.set(remainder, legacy);
          unchanged.push(remainder);
        }
        if (operation.op === 'hide') return unchanged;
        const row = toLegacy(slot);
        const patch = operation.set;
        const course: LegacyCourse = {
          ...row, name: patch.name ?? row.name, teacher: patch.teacher ?? row.teacher, location: patch.location ?? row.location,
          weekday: Number(patch.weekday ?? row.weekday) as CourseSlot['weekday'], start: Number(patch.start ?? row.start),
          end: Number(patch.end ?? row.end), weeks: selected, color: patch.color ?? row.color, note: patch.note ?? row.note,
        };
        const edited = { ...fromLegacy(course, operation.id), classId: slot.classId, code: slot.code,
          adjusted: slot.adjusted, origins: carryOccurrences(slot, course.weeks) };
        if (!operation.slotId) {
          const prefix = `legacy-edit:${JSON.stringify(operation.id)}:`;
          // Keep the school room in the ID even when the v1 edit replaces the displayed room.
          const room = prefix + JSON.stringify(slot.place) + ':';
          edited.id = room + JSON.stringify([slot.id, slot.weeks[0]]);
          legacySources.set(edited, { id: operation.id, prefix, room });
        }
        return [...unchanged, edited];
      });
      slots = next;
      if (hits) applied++;
      if (!hits && operation.op === 'hide') missingCopies.add(operation.id + 'a');
      if (!hits && !operation.quiet) issue(operation.id, `${operation.target}：教务课表里已找不到这门课，修改暂未生效`);
      if (changed) issue(operation.id, `${operation.target}：教务更新了这门课，请核对个人修改`);
    } catch {
      issue(operation?.id, `${operation?.id ?? '未知修改'}：课表修改的数据有误，已跳过`);
    }
  }
  return { slots, applied, issues, byId };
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

function matchingTargets(slots: TimetableSlot[], item: Target) {
  const { slotId, base } = item;
  const sharesWeeks = (slot: TimetableSlot) => !!base && slot.weeks.some(week => base.weeks.includes(week));
  const exact = slotId ? slots.filter(slot => slot.id === slotId && (!base || sharesWeeks(slot))) : [];
  if (exact.length === 1) return exact;

  const match = targetPattern.exec(item.target)!;
  const [weekday, start, end] = match.slice(1).map(Number);
  const samePosition = (slot: TimetableSlot) => weekday === slot.weekday && start === slot.periods[0] && end === slot.periods[1];
  if (!slotId) return slots.filter(slot => slot.source === 'school' && (item.jxbid && slot.classId
    ? item.jxbid === slot.classId && samePosition(slot) : keyFor(slot) === item.target));

  if (!base) return [];
  const oldSchoolId = schoolSlotBaseId(slotId);
  const sameSchoolId = (slot: TimetableSlot) => slot.source === 'school' && schoolSlotBaseId(slot.id) === oldSchoolId;
  const candidates = exact.length ? exact : slots.filter(slot => {
    if (slot.source === 'school') return sameSchoolId(slot) || !!item.jxbid && item.jxbid === slot.classId && samePosition(slot);
    const legacy = legacySources.get(slot);
    if (!legacy) return false;
    // Backups from earlier Atlas builds used one user ID for all rows of a v1 edit.
    if (slotId === 'user:' + legacy.id) return keyFor(slot) === item.target;
    return slotId.startsWith(legacy.prefix) && item.jxbid === slot.classId && samePosition(slot);
  });
  const overlaps = candidates.filter(sharesWeeks);
  if (overlaps.length <= 1) return overlaps;
  const savedSegment = overlaps.filter(slot => sameSchoolId(slot) && datesEqual(slot.weeks, base.weeks));
  if (savedSegment.length === 1) return savedSegment;
  const rooms = overlaps.filter(slot => {
    const legacy = legacySources.get(slot);
    return legacy && slotId.startsWith(legacy.prefix) ? slotId.startsWith(legacy.room) : slot.place === base.location;
  });
  return rooms.length === 1 ? rooms : [];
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

export function overlayEdits(slots: TimetableSlot[], ops: LegacyOp[]) {
  const { byId } = applyOverlay(slots, ops);
  return ops.map(item => ({ id: item.id, op: item.op,
    name: item.op === 'add' ? item.course.name : item.target.slice(0, targetPattern.exec(item.target)!.index),
    issues: byId.get(item.id) ?? [] }));
}

export function termOverlay(doc: OverlayDoc, term: string): LegacyOp[] {
  const ops = doc?.terms && Object.prototype.hasOwnProperty.call(doc.terms, term) ? doc.terms[term] : undefined;
  return Array.isArray(ops) ? cleanSavedOverlay({ terms: { [term]: ops } }).terms[term] ?? [] : [];
}
