import type { Exam } from '../api.ts';
import { normalizedLocal } from '../timetable/time.ts';

export function examStatus(exam: Pick<Exam, 'start' | 'end'>, value: string): Exam['status'] {
  if (!exam.start) return 'unscheduled';
  const now = normalizedLocal(value);
  if (now < normalizedLocal(exam.start)) return 'upcoming';
  return exam.end && now < normalizedLocal(exam.end) ? 'ongoing' : 'finished';
}
