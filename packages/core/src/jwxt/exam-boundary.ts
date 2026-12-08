import { dayDiff } from '../timetable/time.ts';

export const validTerm = (value: string): boolean => /^\d{4}-\d{4}-[123]$/.test(value);

export function precedingTerm(current: string): string | undefined {
  if (!validTerm(current)) return;
  const [first, next, semester] = current.split('-');
  return semester === '1' ? `${Number(first) - 1}-${first}-2` : `${first}-${next}-${Number(semester) - 1}`;
}

export function inExamTermBoundary(current: string, day: string, start?: string | null, knownTerm?: string): boolean {
  // 教务已切到新学期但还没开学（寒暑假）的整段都算交界：上学期补考可能还没考；开学后看六周。校历已发布与未发布同一口径。
  if (start) { const diff = dayDiff(day, start); return diff >= -120 && diff <= 6 * 7; }
  if (knownTerm && knownTerm !== current) return true;
  const [first, next, semester] = current.split('-');
  // Use the usual start dates only when school has not published the calendar.
  const estimated = semester === '1' ? `${first}-09-01` : `${next}-${semester === '2' ? '03' : '07'}-01`;
  // R13-2：校历未发布时，教务已切到新学期但尚未开学（寒暑假）的整段都算交界，上学期补考可能还没考；开学后仍看六周。
  const diff = dayDiff(day, estimated);
  return diff >= -120 && diff <= 6 * 7;
}
