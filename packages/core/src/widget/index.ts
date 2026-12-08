import { flatMap } from '../compat.ts';
import type { Calendar, Exam, Session } from '../api.ts';
import type { WidgetSnapshot } from '../host.ts';
import { addDays, localISO } from '../timetable/time.ts';

export const widgetBudget = 256 * 1024;
export type WidgetStyle = Pick<WidgetSnapshot, 'theme' | 'strings'>;
export const defaultWidgetStyle: WidgetStyle = {
  theme: {
    light: { background: '#faf7f2', foreground: '#28231f', accent: '#9b503f', muted: '#70645c' },
    dark: { background: '#282420', foreground: '#f4ede5', accent: '#e19178', muted: '#b9aca0' },
  },
  strings: { today: '今日课表', next: '下一节课', empty: '今天没有课', exams: '考试安排' },
};
export function widgetSnapshot(now: Date, calendar: Calendar | null, sessions: Session[], exams: Exam[],
  scheduleConfirmed: boolean, style = defaultWidgetStyle): WidgetSnapshot {
  const start = localISO(now);
  const today = start.slice(0, 10) + 'T00:00:00';
  const termBoundary = calendar?.termStart && calendar.weeks ? addDays(calendar.termStart, calendar.weeks * 7) : null;
  const end = termBoundary && termBoundary + 'T00:00:00';
  const dates = sessions.filter(session => session.date && (session.date >= today.slice(0, 10) || session.end > today));
  let incomplete: string | null = null;
  let lastSession = '';
  for (const session of dates) {
    const date = session.date!;
    if ((!session.start || !session.end) && (!incomplete || date < incomplete)) incomplete = date;
    if (date > lastSession) lastSession = date;
  }
  const covered = termBoundary && (scheduleConfirmed ? addDays(termBoundary, -1) : lastSession || null);
  const coveredThrough = covered && incomplete && incomplete <= covered ? addDays(incomplete, -1) : covered;
  const snapshot: WidgetSnapshot = {
    v: 2, generatedAt: start, timezone: 'Asia/Shanghai', termStart: calendar?.termStart ?? null,
    termBoundary, coveredThrough: coveredThrough && coveredThrough >= today.slice(0, 10) ? coveredThrough : null,
    sessions: sessions.filter(session => session.start && session.end > today && (!end || session.start < end) &&
      session.adjusted?.kind !== 'cancelled').map(session => ({
      start: session.start, end: session.end, title: session.name, place: session.place, teacher: session.teacher || undefined,
      periods: session.periods, color: session.color, week: session.week,
    })).sort((a, b) => a.start.localeCompare(b.start)),
    exams: flatMap(exams, exam => exam.start && exam.end && exam.end > start && (!end || exam.start < end) ?
      [{ start: exam.start, end: exam.end, title: exam.name, place: exam.place }] : []),
    ...style,
  };
  return fitSnapshot(snapshot);
}

function fitSnapshot(snapshot: WidgetSnapshot): WidgetSnapshot {
  const encoder = new TextEncoder();
  const bytes = (data: unknown) => encoder.encode(JSON.stringify(data)).length;
  if (bytes(snapshot) <= widgetBudget) return snapshot;
  for (const session of snapshot.sessions) delete session.teacher;
  if (bytes(snapshot) <= widgetBudget) return snapshot;

  const { sessions, exams, ...fixed } = snapshot;
  const result: WidgetSnapshot = { ...fixed, sessions: [], exams: [] };
  const today = snapshot.generatedAt.slice(0, 10);
  // Reserve the serialized date width even if the coverage falls back to null.
  let available = widgetBudget - bytes({ ...result, coveredThrough: today });
  if (available < 0) throw new Error('小组件样式超出存储大小');
  for (let i = 0; i < sessions.length;) {
    const day = sessions[i]!.start.slice(0, 10);
    let end = i, size = 0;
    while (end < sessions.length && sessions[end]!.start.slice(0, 10) === day) {
      size += bytes(sessions[end]) + Number(end > 0);
      end++;
    }
    if (size > available) {
      if (result.coveredThrough && day <= result.coveredThrough) result.coveredThrough = day > today ? addDays(day, -1) : null;
      break;
    }
    result.sessions.push(...sessions.slice(i, end));
    available -= size;
    i = end;
  }
  for (const exam of exams) {
    const size = bytes(exam) + Number(result.exams.length > 0);
    if (size > available) break;
    result.exams.push(exam);
    available -= size;
  }
  return result;
}
