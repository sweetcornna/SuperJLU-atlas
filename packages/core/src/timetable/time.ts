const dayMs = 86_400_000;
const shanghaiOffset = 8 * 3_600_000;
export const localISO = (instant: Date): string => new Date(instant.getTime() + shanghaiOffset).toISOString().slice(0, 19);
export const addDays = (day: string, count: number): string => new Date(Date.parse(day + 'T00:00:00Z') + count * dayMs).toISOString().slice(0, 10);
export const dayDiff = (day: string, from: string): number => (Date.parse(day) - Date.parse(from)) / dayMs;
export const weekdayOf = (day: string): number => new Date(day + 'T00:00:00Z').getUTCDay() || 7;
export const mondayOf = (day: string): string => addDays(day, 1 - weekdayOf(day));
export const validDay = (day: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(day)) && addDays(day, 0) === day;
export const minuteTime = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
export const minuteOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export function normalizedLocal(value: string): string {
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return localISO(new Date(value));
  return value.length === 16 ? value + ':00' : value;
}
