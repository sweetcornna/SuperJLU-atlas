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
export function widgetSnapshot(now: Date, calendar: Calendar | null, sessions: Session[], exams: Exam[], style = defaultWidgetStyle): WidgetSnapshot {
  const start = localISO(now);
  const today = start.slice(0, 10) + 'T00:00:00';
  const termBoundary = calendar?.termStart && calendar.weeks ? addDays(calendar.termStart, calendar.weeks * 7) : null;
  const end = termBoundary && termBoundary + 'T00:00:00';
  return {
    v: 2, generatedAt: start, timezone: 'Asia/Shanghai', termStart: calendar?.termStart ?? null,
    termBoundary, coveredThrough: termBoundary && addDays(termBoundary, -1),
    sessions: sessions.filter(session => session.start && session.end > today && (!end || session.start < end) &&
      session.adjusted?.kind !== 'cancelled').map(session => ({
      start: session.start, end: session.end, title: session.name, place: session.place, teacher: session.teacher || undefined,
      periods: session.periods, color: session.color, week: session.week,
    })).sort((a, b) => a.start.localeCompare(b.start)),
    exams: flatMap(exams, exam => exam.start && exam.end && exam.end > start && (!end || exam.start < end) ?
      [{ start: exam.start, end: exam.end, title: exam.name, place: exam.place }] : []),
    ...style,
  };
}
