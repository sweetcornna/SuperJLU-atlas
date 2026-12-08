import { flatMap } from '../compat.ts';
import type { Calendar, Exam, Grade, Period } from '../api.ts';
import { finite, makeGrades } from '../grades/index.ts';
import { hashText, bitmapWeeks, parseWeeks, slotFrom } from '../timetable/index.ts';
import type { Pattern, TimetableAdjustment, TimetableSlot } from '../timetable/index.ts';
import { mondayOf, validDay } from '../timetable/time.ts';

export type Row = Record<string, unknown>;
export const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
export const s = (value: unknown): string => {
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number' && Number.isFinite(value)) return String(Number(value.toPrecision(10)));
  return typeof value === 'string' ? value.trim().replace(/^(-?\d+)\.0$/, '$1') : '';
};
export const first = (row: Row, ...keys: string[]) => keys.map(key => s(row[key])).find(Boolean) ?? '';
export const fields = (row: Row, ...keys: string[]) => first(row, ...flatMap(keys, key => [key + '_DISPLAY', key]));
export const teachers = (raw: string) => raw.split(',').map(part => part.split('/')[0]!.trim()).filter(Boolean).join(',');

export function normDate(raw: unknown): string {
  const match = /^(\d{4})(?:[-/.](\d{1,2})[-/.](\d{1,2})|(\d{2})(\d{2}))/.exec(s(raw));
  if (!match) return '';
  const date = `${match[1]}-${(match[2] ?? match[4])!.padStart(2, '0')}-${(match[3] ?? match[5])!.padStart(2, '0')}`;
  return validDay(date) ? date : '';
}

export function normTime(raw: unknown): string {
  const match = /^(\d{1,2}):?(\d{2})(?::\d{2})?$/.exec(s(raw));
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return '';
  return `${match[1]!.padStart(2, '0')}:${match[2]}`;
}

export function parseCourse(row: Row): TimetableSlot | null {
  const name = s(row.KCM);
  const weekday = finite(s(row.SKXQ)) as TimetableSlot['weekday'] | null;
  const start = finite(s(row.KSJC)), end = finite(s(row.JSJC));
  const weeks = bitmapWeeks(s(row.SKZC));
  if (!name || !weekday || weekday < 1 || weekday > 7 || !Number.isInteger(weekday) ||
    !start || !end || start < 1 || start > end || !Number.isInteger(start) || !Number.isInteger(end) || !weeks.length) return null;
  return slotFrom({ name, weekday, periods: [start, end], weeks, teacher: teachers(s(row.SKJS)), place: s(row.JASMC) || '待定',
    classId: s(row.JXBID) || undefined, code: s(row.KCH) || undefined, source: 'school',
    note: ['1', '是'].includes(s(row.ISTK)) || s(row.ISTK_DISPLAY) === '是' ? '教务标记有调课或停课' : undefined });
}

// The original WeChat snapshot reader requires positive credits. Atlas sync includes zero.
export function parseGrades(rows: Row[], minimumCredit = Number.MIN_VALUE): Grade[] {
  return makeGrades(flatMap(rows, row => {
    const name = s(row.KCM), credit = finite(s(row.XF)), scoreText = first(row, 'ZCJ', 'XSZCJMC', 'DJCJMC');
    const reportedPoint = ['XFJD', 'JD', 'CJJD', 'KCJD'].map(key => finite(s(row[key]))).find(value => value !== null && value >= 0) ?? null;
    if (!name || (!scoreText && reportedPoint === null) || credit === null || credit < minimumCredit) return [];
    const attempts = ['CJLXDM_DISPLAY', 'CJLX_DISPLAY', 'CJLXMC', 'CXLB_DISPLAY', 'CXYY_DISPLAY', 'CXYYMC'].map(key => s(row[key]));
    const retake = attempts.some(label => /不及格重修|不通过重修|重修.*不及格/.test(label)) ? 'failed-retake' as const :
      attempts.some(label => /自愿重修|提高重修|刷分/.test(label)) ? 'voluntary-retake' as const : null;
    return [{ name, credit, scoreText, reportedPoint, retake, term: s(row.XNXQDM), code: s(row.KCH) || undefined,
      nature: first(row, 'KCXZDM_DISPLAY', 'KCXZMC', 'KCXZ_DISPLAY', 'KCXZ'), category: fields(row, 'KCLBDM', 'KCLB') }];
  }));
}

export function parseCalendar(row: Row, termId: string): Calendar | null {
  const start = normDate(row.XQKSRQ);
  if (!start) return null;
  return { termId, termName: first(row, 'XNXQDM_DISPLAY', 'XNXQMC') || termId, termStart: mondayOf(start),
    weeks: Math.trunc(finite(s(row.ZZC)) ?? finite(s(row.ZJXZC)) ?? 0), source: 'school' };
}

export function parsePeriods(rows: Row[]): Period[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    if (['0', '否', 'false'].includes(s(row.SFSY))) continue;
    const campus = s(row.XXXQ);
    const group = groups.get(campus);
    if (group) group.push(row);
    else groups.set(campus, [row]);
  }
  let selected: Row[] = [];
  for (const group of groups.values()) if (group.length > selected.length) selected = group;
  const periods = new Map<number, Period>();
  for (const row of selected) {
    const n = Math.trunc(finite(s(row.DM)) || finite(s(row.PX)) || Number(s(row.MC).replace(/\D/g, '')));
    const start = normTime(row.KSSJ), end = normTime(row.JSSJ);
    if (n > 0 && start && end && !periods.has(n)) periods.set(n, { n, start, end });
  }
  return [...periods.values()].sort((a, b) => a.n - b.n);
}

export { examStatus } from './exam-status.ts';
export function parseExam(row: Row, term = s(row.XNXQDM)): Exam | null {
  const name = s(row.KCM);
  if (!name) return null;
  const raw = s(row.KSSJMS).normalize('NFKC');
  const match = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s*(\d{1,2}:\d{2})\s*[-~至到–]\s*(\d{1,2}:\d{2})/.exec(raw);
  const date = (match && normDate(`${match[1]}-${match[2]}-${match[3]}`)) || normDate(row.KSRQ) || null;
  const from = normTime(match?.[4]), to = normTime(match?.[5]);
  const start = date && from && to && from < to ? `${date}T${from}` : null;
  const end = start ? `${date}T${to}` : null;
  const place = s(row.JASMC) || '待定', seat = s(row.ZWH) || undefined, kind = s(row.KSMC) || undefined;
  const classId = s(row.JXBID), examType = first(row, 'KSLXDM', 'KSLX') || kind;
  const identity = classId && term && examType ? [term, classId, first(row, 'KCH', 'KCDM') || name, examType]
    : [term, name, date, start, place, seat, kind];
  const id = first(row, 'KSRWID', 'WID') || hashText(JSON.stringify(identity));
  return { id, name, date, start, end, place, seat, kind, term: term || undefined, status: start ? 'upcoming' : 'unscheduled' };
}

function roomName(raw: string): string {
  const parts = raw.split('-').map(part => part.trim()).filter(Boolean);
  return (parts.length >= 3 ? parts.slice(1) : parts).join('');
}

function adjustmentPattern(row: Row, prefix: '' | 'X'): Pattern | null {
  const weekday = Math.trunc(Number(s(row[prefix + 'SKXQ']))) as Pattern['weekday'];
  const start = Math.trunc(Number(s(row[prefix + 'KSJC'])));
  const end = Math.trunc(Number(s(row[prefix + 'JSJC'])));
  const bitmap = s(row[prefix + 'SKZC']);
  const weeksOf = (value: string) => /^[01]{4,}$/.test(value) ? bitmapWeeks(value) : parseWeeks(value);
  const bits = weeksOf(bitmap);
  const weeks = bits.length ? bits : weeksOf(s(row[prefix + 'ZCMC']));
  return weekday >= 1 && weekday <= 7 && start >= 1 && end >= start && weeks.length ? { weekday, periods: [start, end], weeks } : null;
}
export function parseAdjustment(row: Row): TimetableAdjustment | null {
  const course = s(row.KCM), old = adjustmentPattern(row, '');
  const place = roomName(first(row, 'XJASMC', 'XJASDM_DISPLAY'));
  const teacher = teachers(s(row.XSKJS));
  const replacement = adjustmentPattern(row, 'X') ?? (place || teacher ? old : null);
  if (!course || !old && !replacement) return null;
  const classId = s(row.JXBID), appliedAt = s(row.SQSJ);
  const label = s(row.TKLXDM_DISPLAY) || (!replacement ? '停课' : !old ? '补课' :
    JSON.stringify(old) === JSON.stringify(replacement) ? teacher && !place ? '换教师' : '换教室' : '调课');
  const id = first(row, 'WID', 'TKID') || hashText(JSON.stringify([course, classId, appliedAt, old, replacement, place, teacher]));
  return { id, course, classId, old, replacement, place, teacher, appliedAt, label };
}

/** The v1 probe recorded the endpoint and an empty result. Recognize only complete patterns using established school fields. */
export function parseCampusAdjustment(row: Row): TimetableAdjustment | null {
  if (s(row.KCM)) {
    const course = parseAdjustment(row);
    return course?.old && course.replacement ? course : null;
  }
  const pattern = (prefix: '' | 'X') => adjustmentPattern({
    ...row, [prefix + 'KSJC']: 1, [prefix + 'JSJC']: 20,
  }, prefix);
  const old = pattern(''), replacement = pattern('X');
  if (!old || !replacement || old.weeks.length !== replacement.weeks.length) return null;
  return { id: 'campus:' + hashText(JSON.stringify([old, replacement])), course: '全校课程',
    campus: true, old, replacement, label: '整体调课', appliedAt: s(row.SQSJ) };
}
