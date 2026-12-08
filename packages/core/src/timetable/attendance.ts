import type { AttendanceSession, Calendar, Period, SuperJLU } from '../api.ts';
import { sessionsForDay, sessionsForWeek } from './index.ts';
import type { TimetableSlot } from './index.ts';
import { addDays } from './time.ts';

export const attending = <T extends AttendanceSession>(sessions: T[]): T[] =>
  sessions.filter(item => item.adjusted?.kind !== 'cancelled');

export function attendance(app: SuperJLU, query: { date: string } | { week: number; weekday?: number }) {
  if (app.schedule.attendance) return app.schedule.attendance(query);
  if ('date' in query) return { date: query.date, items: attending(app.schedule.day(query.date)) };
  const start = app.state.get().calendar?.termStart;
  const date = start && query.weekday !== undefined ? addDays(start, (query.week - 1) * 7 + query.weekday - 1) : null;
  return { date, items: attending(date ? app.schedule.day(date) : app.schedule.week(query.week)) };
}

export function slotAttendance(slots: TimetableSlot[], calendar: Calendar | null, periods: Period[],
  query: Parameters<typeof attendance>[1]) {
  if ('date' in query) return { date: query.date, items: sessionsForDay(slots, [], calendar, periods, query.date) };
  const { week, weekday } = query;
  const start = calendar?.termStart;
  const date = start && weekday !== undefined ? addDays(start, (week - 1) * 7 + weekday - 1) : null;
  const selected = weekday === undefined ? slots : slots.filter(slot => slot.weekday === weekday);
  if (start) return { date, items: sessionsForWeek(selected, [], calendar, periods, week) };
  const items = selected.filter(slot => slot.weeks.includes(week)).sort((a, b) =>
    a.weekday - b.weekday || a.periods[0] - b.periods[0]).map(({ id, name, place, teacher, periods, color, adjusted }) =>
    ({ slotId: id, name, place, teacher, periods, color, ...(adjusted && { adjusted }), week, date: null, start: '', end: '' }));
  return { date, items };
}
