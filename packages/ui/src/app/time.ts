// 时间工具：一律按 Asia/Shanghai（UTC+8，无夏令时）计算，不依赖设备时区。
// api.ts 约定所有时间是上海本地时间的 ISO 字符串（YYYY-MM-DD / YYYY-MM-DDTHH:MM[:SS] / HH:MM）。

const OFFSET = 8 * 3600_000;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

export interface ShParts { y: number; m: number; d: number; hh: number; mm: number; ss: number; weekday: number /* 1=周一 … 7=周日 */ }

export function shParts(date: Date): ShParts {
  const t = new Date(date.getTime() + OFFSET);
  const wd = t.getUTCDay();
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), hh: t.getUTCHours(), mm: t.getUTCMinutes(), ss: t.getUTCSeconds(), weekday: wd === 0 ? 7 : wd };
}
/** 上海日期 YYYY-MM-DD */
export function shDate(date: Date): string { const p = shParts(date); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; }
/** 上海本地 ISO：YYYY-MM-DDTHH:MM:SS（无时区后缀，与核心约定一致） */
export function shIso(date: Date): string { const p = shParts(date); return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.hh)}:${pad(p.mm)}:${pad(p.ss)}`; }
/** 当天已过分钟数 */
export function shMinutes(date: Date): number { const p = shParts(date); return p.hh * 60 + p.mm; }

/** YYYY-MM-DD → 该日 0 点（按上海）对应的 UTC 毫秒。非法返回 NaN。 */
export function dayMs(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return NaN;
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!) - OFFSET;
}
/** 上海本地 ISO 日期时间（或 Date）→ 时间戳 */
export function isoMs(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(iso);
  if (!m) return NaN;
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) - OFFSET;
}
export function addDays(iso: string, n: number): string { return shDate(new Date(dayMs(iso) + n * DAY)); }
export function diffDays(a: string, b: string): number { return Math.round((dayMs(a) - dayMs(b)) / DAY); }
export function weekdayOf(iso: string): number { return shParts(new Date(dayMs(iso))).weekday; }
/** "08:00" 或 "2026-10-27T08:00:00" → 当天分钟数；无法解析返回 NaN */
export function toMinutes(t: string): number {
  const m = /(?:^|T)(\d{1,2}):(\d{2})/.exec(t);
  return m ? +m[1]! * 60 + +m[2]! : NaN;
}
/** 取 "HH:MM"：接受 "08:00" 或 ISO 日期时间 */
export function hm(t: string): string {
  const n = toMinutes(t);
  return Number.isNaN(n) ? '' : `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;
}
export const WEEKDAY_CN = ['一', '二', '三', '四', '五', '六', '日'] as const;
export function weekdayLabel(wd: number): string { return '周' + (WEEKDAY_CN[wd - 1] ?? '?'); }
/** "10月27日" */
export function monthDay(iso: string): string { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso); return m ? `${+m[1]!}月${+m[2]!}日` : ''; }
/** "10/27" */
export function shortDate(iso: string): string { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso); return m ? `${+m[1]!}/${+m[2]!}` : ''; }
