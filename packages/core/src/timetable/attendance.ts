import type { AttendanceSession, SuperJLU } from '../api.ts';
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
