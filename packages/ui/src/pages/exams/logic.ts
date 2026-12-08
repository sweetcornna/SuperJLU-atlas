// 考试页纯逻辑（node --test 可测）：时间解析、阶段与倒计时（修 ui-B13）、排序分组。
// 阶段一律由 UI 按"现在"重新计算（核心的 Exam.status 是同步时刻的快照，会过期）：开始前 upcoming、开始后到结束前 ongoing、结束后 finished。
import type { Exam } from '../../types.ts';
import { diffDays, hm, isoMs, monthDay, shDate, weekdayLabel, weekdayOf } from '../../app/time.ts';

export type ExamPhase = 'unscheduled' | 'upcoming' | 'ongoing' | 'finished';

/**
 * 考试的起止时间戳（上海时间）。兼容两种写法：
 *   真实核心：start/end = "YYYY-MM-DDTHH:MM"；旧/简写：start/end = "HH:MM" + date。
 * 没有开始时间 → null（时间待定）；没有结束时间 → 结束 = 开始 + 2 小时（只用于判定阶段）。
 */
export function examTimes(e: Pick<Exam, 'date' | 'start' | 'end'>): { start: number; end: number; hasEnd: boolean } | null {
  const full = (t: string | null) => (!t ? NaN : /^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/.test(t) ? isoMs(t) : e.date && /^\d{1,2}:\d{2}/.test(t) ? isoMs(e.date + 'T' + t.padStart(5, '0')) : NaN);
  const start = full(e.start);
  if (!Number.isFinite(start)) return null;
  const end = full(e.end);
  const hasEnd = Number.isFinite(end) && end > start;
  return { start, end: hasEnd ? end : start + 2 * 3600_000, hasEnd };
}

export interface ExamView {
  exam: Exam; phase: ExamPhase; start: number | null; end: number | null;
  /** 倒计时大字与单位，如 "12" + "天后"、"明天" + "08:00"、"45" + "分钟后"、"进行中" + "还剩 30 分钟" */
  big: string; unit: string;
  /** 时间一行：11月3日 周二 08:00–10:00 / 11月3日 周二 · 时间待定 / 时间待定 */
  when: string;
  /** 读屏完整描述 */
  aria: string;
  /** 三天内（含当天）开考 */
  soon: boolean; today: boolean;
}

export function examView(exam: Exam, now: Date): ExamView {
  const t = examTimes(exam), nowMs = now.getTime(), today = shDate(now);
  const date = exam.date ?? (t ? shDate(new Date(t.start)) : null);
  const dayPart = date ? `${monthDay(date)} ${weekdayLabel(weekdayOf(date))}` : '';
  const when = !t ? (dayPart ? dayPart + ' · 时间待定' : '时间待定') : `${dayPart} ${hm(exam.start!)}${t.hasEnd ? '–' + hm(exam.end!) : ''}`;
  const base = { exam, start: t?.start ?? null, end: t?.end ?? null, when, today: date === today };
  if (!t) return { ...base, phase: 'unscheduled', big: '待定', unit: '时间未公布', aria: `${exam.name}，时间待定`, soon: false };
  if (nowMs >= t.end) return { ...base, phase: 'finished', big: '已结束', unit: dayPart, aria: `${exam.name}，已结束`, soon: false };
  if (nowMs >= t.start) {
    const left = Math.max(1, Math.ceil((t.end - nowMs) / 60_000));
    return { ...base, phase: 'ongoing', big: '进行中', unit: t.hasEnd ? `还剩 ${left} 分钟` : '已开考', aria: `${exam.name}，正在进行${t.hasEnd ? '，还剩 ' + left + ' 分钟' : ''}`, soon: true };
  }
  const days = diffDays(date!, today);
  const mins = Math.ceil((t.start - nowMs) / 60_000);
  let big: string, unit: string;
  if (days >= 2) { big = String(days); unit = '天后'; }
  else if (days === 1) { big = '明天'; unit = hm(exam.start!); }
  else if (mins >= 120) { big = String(Math.floor(mins / 60)); unit = '小时后'; }
  else { big = String(mins); unit = '分钟后'; }
  const spoken = days === 1 ? `明天 ${hm(exam.start!)} 开考` : big + ' ' + unit + '开考';
  return { ...base, phase: 'upcoming', big, unit, aria: `${exam.name}，${spoken}`, soon: days <= 3 };
}

/**
 * 待考：开考前 + 进行中，按「现在」判定，与考试页「N 场待考」同口径（UI8-6：「更多」不读核心快照里的 status）。
 * R12-UI4：只公布了日期、还没公布时段的，日期是今天或以后也算（与核心 pendingExam 一致）；阶段仍是「时间待定」，不倒计时、不导出日历。
 */
export const isPending = (e: Exam, now: Date): boolean => { const t = examTimes(e); return t ? now.getTime() < t.end : !!e.date && e.date >= shDate(now); };
export const pendingExams = (exams: readonly Exam[], now: Date): Exam[] => exams.filter(e => isPending(e, now));

const ORDER: Record<ExamPhase, number> = { ongoing: 0, upcoming: 1, unscheduled: 2, finished: 3 };
/** 进行中 → 即将（按开始时间升序）→ 待定（按名称）→ 已结束（最近的在前）。 */
export function sortExams(views: ExamView[]): ExamView[] {
  return [...views].sort((a, b) => ORDER[a.phase] - ORDER[b.phase]
    || (a.phase === 'finished' ? (b.start ?? 0) - (a.start ?? 0) : (a.start ?? 0) - (b.start ?? 0))
    || (a.exam.name < b.exam.name ? -1 : a.exam.name > b.exam.name ? 1 : 0)); // 不用 localeCompare：首次调用初始化 ICU 很贵
}

