import { dayDiff } from '../timetable/time.ts';

export const validTerm = (value: string): boolean => /^\d{4}-\d{4}-[123]$/.test(value);

export function precedingTerm(current: string): string | undefined {
  if (!validTerm(current)) return;
  const [first, next, semester] = current.split('-');
  return semester === '1' ? `${Number(first) - 1}-${first}-2` : `${first}-${next}-${Number(semester) - 1}`;
}

export function inExamTermBoundary(current: string, day: string, start?: string | null, knownTerm?: string): boolean {
  if (start) return Math.abs(dayDiff(day, start)) <= 6 * 7;
  if (knownTerm && knownTerm !== current) return true;
  const [first, next, semester] = current.split('-');
  // Use the usual start dates only when school has not published the calendar.
  const estimated = semester === '1' ? `${first}-09-01` : `${next}-${semester === '2' ? '03' : '07'}-01`;
  return Math.abs(dayDiff(day, estimated)) <= 6 * 7;
}
