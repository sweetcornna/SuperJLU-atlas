import { flatMap, fromEntries } from '../compat.ts';
import type { Adjustment, Calendar, CourseSlot, Period, Session } from '../api.ts';
import { addDays, dayDiff, minuteOf, minuteTime, validDay, weekdayOf } from './time.ts';

export type TimetableSlot = CourseSlot & {
  classId?: string;
  code?: string;
  adjusted?: Session['adjusted'];
  origins?: Record<number, string>;
};
export interface Pattern { weekday: CourseSlot['weekday']; periods: [number, number]; weeks: number[] }
export interface TimetableAdjustment {
  id: string;
  course: string;
  campus?: true;
  classId?: string;
  label: string;
  appliedAt?: string;
  old: Pattern | null;
  replacement: Pattern | null;
  place?: string;
  teacher?: string;
}

const defaultStarts = ['08:00', '08:55', '10:00', '10:55', '13:30', '14:25', '15:30', '16:25', '18:30', '19:25', '20:20', '21:15', '22:10', '23:05'];
export const defaultPeriods: Period[] = defaultStarts.map((start, index) => ({
  n: index + 1, start, end: minuteTime(minuteOf(start) + 45),
}));
export function mergePeriods(periods: Period[], slots: CourseSlot[] = []): Period[] {
  if (!periods.length) return defaultPeriods;
  const personal = new Set(flatMap(slots.filter(slot => slot.source === 'user'), slot => slot.periods));
  const used = new Set(periods.map(period => period.n));
  return [...periods, ...defaultPeriods.filter(period => personal.has(period.n) && !used.has(period.n))]
    .sort((a, b) => a.n - b.n);
}

export function bitmapWeeks(bitmap: string): number[] {
  const weeks: number[] = [];
  for (let i = 0; i < bitmap.length; ++i) if (bitmap[i] === '1') weeks.push(i + 1);
  return weeks;
}

export function parseWeeks(text: string): number[] {
  const weeks = new Set<number>();
  const pieces = text.normalize('NFKC').replace(/[第周\s]/g, '').replace(/[()]/g, '').split(/[,、]/);
  for (const piece of pieces) {
    const match = /^(\d{1,3})(?:[-–~至](\d{1,3}))?([单双])?$/.exec(piece);
    if (!match) continue;
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    for (let week = Math.max(1, start); week <= end; week++) {
      if (match[3] === '单' && week % 2 === 0 || match[3] === '双' && week % 2 !== 0) continue;
      weeks.add(week);
    }
  }
  return [...weeks].sort((a, b) => a - b);
}

export function hashText(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; ++i) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

const colors = ['#9b503f', '#566f5d', '#615995', '#906822', '#466d8b', '#9b516f', '#845e41'];
export function isCourseColor(color: unknown): color is string {
  return typeof color === 'string' && (/^c(?:[0-9]|1[01])$/.test(color) || color.length === 7 && colors.includes(color.toLowerCase()));
}

export function slotFrom(source: Omit<TimetableSlot, 'id' | 'color'> & { id?: string; color?: string }): TimetableSlot {
  const key = JSON.stringify([source.classId || source.name, source.weekday, ...source.periods, source.place, source.teacher]);
  const hue = Number.parseInt(hashText(source.name), 36) % colors.length;
  return { ...source, id: source.id ?? key, color: source.color || colors[hue]! };
}

export function weekOf(day: string, start: string | null): number {
  return start && validDay(day) ? Math.floor(dayDiff(day, start) / 7) + 1 : 0;
}
export function currentWeek(day: string, calendar: Calendar | null): number | null {
  const week = weekOf(day, calendar?.termStart ?? null);
  const weeks = calendar?.weeks ?? 0;
  return week >= 1 && (!weeks || week <= weeks) ? week : null;
}

const overlaps = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1];
const equalsPattern = (a: Pattern, b: Pattern) =>
  a.weekday === b.weekday && a.periods[0] === b.periods[0] && a.periods[1] === b.periods[1] &&
  a.weeks.length === b.weeks.length && a.weeks.every((week, i) => week === b.weeks[i]);
function adjustmentKind(item: TimetableAdjustment): Adjustment['kind'] {
  if (!item.replacement) return 'cancelled';
  if (!item.old) return 'added';
  if (!equalsPattern(item.old, item.replacement)) return 'moved';
  return item.teacher && !item.place ? 'teacher' : 'place';
}
function detailOf(item: TimetableAdjustment, template?: TimetableSlot): string {
  const from = item.old;
  const old = from ? `：原 周${'一二三四五六日'[from.weekday - 1]} 第${from.periods.join('-')}节 第${from.weeks.join(',')}周` : '';
  return item.label + old + (from && template?.place ? ` · ${template.place}` : '') + (item.appliedAt ? `（${item.appliedAt.slice(0, 10)} 申请）` : '');
}

function occurrenceKey(slot: TimetableSlot, week: number): string {
  return slot.origins?.[week] ?? JSON.stringify([slot.source === 'user' ? slot.id : slot.classId || slot.name,
    slot.weekday, ...slot.periods, week]);
}
const sessionKeys = new WeakMap<Session, string>();
export const sessionKey = (session: Session): string => sessionKeys.get(session) ?? JSON.stringify([session.slotId, session.week]);

export function carryOccurrences(original: TimetableSlot, weeks: number[]): Record<number, string> {
  return fromEntries(weeks.map(week => [week, occurrenceKey(original, week)]));
}

export const schoolSlotBaseId = (id: string): string => id.replace(/:weeks:[\d,]+$/, '');

function splitSchoolSlots(slots: TimetableSlot[]): TimetableSlot[] {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { id } of slots) {
    if (seen.has(id)) shared.add(id);
    seen.add(id);
  }
  if (!shared.size) return slots;
  const segments = new Set<string>();
  return flatMap(slots, slot => {
    if (!shared.has(slot.id)) return [slot];
    const id = `${slot.id}:weeks:${slot.weeks.join(',')}`;
    if (segments.has(id)) return [];
    segments.add(id);
    return [{ ...slot, id }];
  });
}

export function applyAdjustments(slots: TimetableSlot[], adjustments: TimetableAdjustment[]) {
  // Use the same segment IDs for freshly synced rows and pre-upgrade cached timetables.
  let merged = splitSchoolSlots(slots);
  const cancelled: TimetableSlot[] = [];
  // EMAP orders by descending application time, including ties.
  const personal = adjustments.filter(change => !change.campus);
  const ordered = [...adjustments].reverse().sort((a, b) => (a.appliedAt ?? '').localeCompare(b.appliedAt ?? ''));
  for (const change of ordered) {
    const { old, replacement } = change;
    if (change.campus) {
      if (!old || !replacement) continue;
      const mapped = new Map(old.weeks.map((week, index) => [week, replacement.weeks[index]!]));
      merged = flatMap(merged, slot => {
        if (slot.weekday !== old.weekday) return [slot];
        const moved = slot.weeks.filter(week => mapped.has(week) && !personal.some(item =>
          item.old?.weekday === slot.weekday && item.old.weeks.includes(week) && overlaps(slot.periods, item.old.periods) &&
          (item.classId && slot.classId ? item.classId === slot.classId : item.course === slot.name)));
        if (!moved.length) return [slot];
        const weeks = slot.weeks.filter(week => !moved.includes(week));
        const updated = moved.map(week => {
          const newWeek = mapped.get(week)!;
          const detail = detailOf({ ...change, old: { ...old, periods: slot.periods, weeks: [week] } }, slot);
          return { ...slot, id: 'adjust:' + hashText(JSON.stringify([slot.id, week])),
            weekday: replacement.weekday, weeks: [newWeek], note: detail, adjusted: { kind: 'moved' as const, detail },
            origins: { [newWeek]: occurrenceKey(slot, week) } };
        });
        return weeks.length ? [{ ...slot, weeks }, ...updated] : updated;
      });
      continue;
    }
    const same = (slot: TimetableSlot) => slot.classId && change.classId ? slot.classId === change.classId : slot.name === change.course;
    const template = merged.find(slot => same(slot) && old && slot.weekday === old.weekday &&
      overlaps(slot.periods, old.periods) && slot.weeks.some(week => old.weeks.includes(week))) ?? merged.find(same);
    const detail = detailOf(change, template);
    const replaced = new Map<number, string>();
    if (old) {
      merged = flatMap(merged, slot => {
        if (!same(slot) || slot.weekday !== old.weekday || !overlaps(slot.periods, old.periods)) return [slot];
        const removed = slot.weeks.filter(week => old.weeks.includes(week));
        if (!removed.length) return [slot];
        for (const week of removed) if (!replaced.has(week)) replaced.set(week, occurrenceKey(slot, week));
        if (!replacement) cancelled.push({ ...slot, weeks: removed, adjusted: { kind: 'cancelled', detail } });
        const weeks = slot.weeks.filter(week => !old.weeks.includes(week));
        return weeks.length ? [{ ...slot, weeks }] : [];
      });
    }
    if (!replacement) continue;
    const place = change.place || template?.place || '待定';
    const teacher = change.teacher || template?.teacher || '';
    const weeks = replacement.weeks.filter(week => !merged.some(slot => same(slot) && slot.weekday === replacement.weekday &&
      slot.periods[0] === replacement.periods[0] && slot.periods[1] === replacement.periods[1] &&
      slot.place === place && slot.teacher === teacher && slot.weeks.includes(week)));
    const origins = fromEntries(flatMap(replacement.weeks, (week, i) => {
      const origin = old && replaced.get(old.weeks[i]!);
      return origin ? [[week, origin]] : [];
    }));
    if (weeks.length) merged = [...merged, slotFrom({
      ...replacement, id: `adjust:${change.id}`, name: change.course, source: 'school', place, teacher, weeks,
      classId: change.classId || template?.classId, code: template?.code, note: detail, origins,
      adjusted: { kind: old ? 'moved' : 'added', detail },
    })];
  }
  return { slots: merged, cancelled };
}

export function datedAdjustments(adjustments: TimetableAdjustment[], calendar: Calendar | null): Adjustment[] {
  const start = calendar?.termStart;
  return flatMap(adjustments, item => {
    const datePattern = (pattern: Pattern | null, index: number) => start && pattern?.weeks[index] !== undefined ?
      { date: addDays(start, (pattern.weeks[index]! - 1) * 7 + pattern.weekday - 1), periods: pattern.periods } : undefined;
    const count = start ? Math.max(item.old?.weeks.length ?? 0, item.replacement?.weeks.length ?? 0, 1) : 1;
    return Array.from({ length: count }, (_, i) => {
      const to = datePattern(item.replacement, i);
      return { id: `${item.id}:${i}`, kind: adjustmentKind(item), course: item.course, detail: detailOf(item),
        from: datePattern(item.old, i), to: to && { ...to, place: item.place } };
    });
  });
}

export function sessionsForWeek(slots: TimetableSlot[], cancelled: TimetableSlot[], calendar: Calendar | null, periods: Period[], week: number): Session[] {
  const start = calendar?.termStart;
  if (!start || !Number.isInteger(week) || week < 1) return [];
  const times = new Map(periods.map(period => [period.n, period]));
  return [...slots, ...cancelled].filter(slot => slot.weeks.includes(week)).map(slot => {
    const date = addDays(start, (week - 1) * 7 + slot.weekday - 1);
    const first = times.get(slot.periods[0]);
    const last = times.get(slot.periods[1]);
    const endDate = first && last && last.end <= first.start ? addDays(date, 1) : date;
    const session: Session = {
      slotId: slot.id, name: slot.name, place: slot.place, teacher: slot.teacher, periods: slot.periods,
      color: slot.color, date, start: first ? `${date}T${first.start}:00` : '',
      end: last ? `${endDate}T${last.end}:00` : '', week, adjusted: slot.adjusted,
    };
    sessionKeys.set(session, occurrenceKey(slot, week));
    return session;
  }).sort((a, b) => a.date.localeCompare(b.date) || a.periods[0] - b.periods[0]);
}

export const attendance = (sessions: Session[]): Session[] => sessions.filter(session => session.adjusted?.kind !== 'cancelled');
export function sessionsForDay(slots: TimetableSlot[], cancelled: TimetableSlot[], calendar: Calendar | null, periods: Period[], date: string): Session[] {
  if (!validDay(date)) return [];
  const sessions = (day: string) => {
    const weekday = weekdayOf(day);
    return sessionsForWeek(slots.filter(slot => slot.weekday === weekday), cancelled.filter(slot => slot.weekday === weekday),
      calendar, periods, weekOf(day, calendar?.termStart ?? null));
  };
  return [...sessions(addDays(date, -1)).filter(item => item.end > date + 'T00:00:00'), ...sessions(date)];
}
export function termSessions(slots: TimetableSlot[], calendar: Calendar | null, periods: Period[]): Session[] {
  const weeks = [...new Set(flatMap(slots, slot => slot.weeks))].sort((a, b) => a - b);
  return flatMap(weeks, week => sessionsForWeek(slots, [], calendar, periods, week)).sort((a, b) => a.start.localeCompare(b.start));
}
