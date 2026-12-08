import type { Exam } from '../api.ts';

function examTime(exam: Exam, value: string | null) {
  if (!value) return NaN;
  const local = value.includes('T') ? value : `${exam.date}T${value}`;
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(local) ? local : local + '+08:00');
}

export function examRows(exams: Exam[], includePast: boolean, now = Date.now()) {
  return exams.map(exam => ({ exam, start: examTime(exam, exam.start), end: examTime(exam, exam.end) }))
    .filter(({ start, end }) => includePast || !Number.isFinite(start) || (Number.isFinite(end) ? end : start) >= now)
    .sort((a, b) => (Number.isFinite(a.start) ? a.start : Infinity) - (Number.isFinite(b.start) ? b.start : Infinity))
    .map(({ exam, start, end }) => {
      const minutesUntil = Number.isFinite(start) && start >= now ? Math.ceil((start - now) / 60_000) : null;
      const status = !Number.isFinite(start) ? 'unscheduled' : start > now ? 'upcoming' : end > now ? 'ongoing' : 'finished';
      const countdown = minutesUntil !== null
        ? `${Math.floor(minutesUntil / 1440)} 天 ${Math.floor(minutesUntil / 60) % 24} 小时 ${minutesUntil % 60} 分钟`
        : !Number.isFinite(start) ? '时间待定' : end > now ? '考试进行中' : '已结束';
      return { ...exam, status, minutesUntil, countdown };
    });
}

