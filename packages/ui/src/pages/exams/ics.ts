// 考试 → iCalendar（RFC 5545）。核心的 schedule.exportIcs 只导出课程，考试由这里生成：
// 文本按规范转义（\\ ; , 换行），每行按 UTF-8 字节折行到 ≤ 75 octets，CRLF 换行，带 Asia/Shanghai VTIMEZONE。
// UID 只由考试 id（教务 KSRWID/WID）决定：同一场考试重复导入不会重复，改期后再导入按「更新」处理（UI4-P3-8）；
// SEQUENCE 取导出时刻（2026 年起的分钟数），保证后导出的版本序号更大，日历据此用新时间替换旧事件。
import type { Exam } from '../../types.ts';
import { examTimes } from './logic.ts';

export const escapeText = (s: string) => s.replace(/[\\;,]/g, m => '\\' + m).replace(/\r\n|[\r\n]/g, '\\n');

/** 按 UTF-8 字节折行：每个物理行 ≤ 75 octets，续行以一个空格开头（空格计入长度）。 */
export function fold(line: string): string {
  let out = '', bytes = 0;
  for (const ch of line) {
    const c = ch.codePointAt(0)!, w = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (bytes + w > 75) { out += '\r\n '; bytes = 1; }
    out += ch; bytes += w;
  }
  return out;
}

/** FNV-1a 32 位，十六进制。 */
function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

const pad = (n: number) => String(n).padStart(2, '0');
/** 时间戳 → 上海本地 YYYYMMDDTHHMMSS */
function local(ms: number): string {
  const d = new Date(ms + 8 * 3600_000);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00`;
}
const utc = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** 提醒：分钟数 → TRIGGER 值（1440 → -P1D，60 → -PT1H，15 → -PT15M）。 */
export function trigger(min: number): string {
  if (min % 1440 === 0) return `-P${min / 1440}D`;
  if (min % 60 === 0) return `-PT${min / 60}H`;
  return `-PT${min}M`;
}

/**
 * 生成日历。只导出有开考时间的考试（时间待定的跳过并计入 skipped）；已结束的默认也跳过。
 * alarms：提前提醒分钟数（默认提前一天和一小时）。
 */
export function examsIcs(exams: Exam[], now: Date, opts: { alarms?: number[]; includeFinished?: boolean } = {}): { ics: string; count: number; skipped: number } {
  const alarms = (opts.alarms ?? [1440, 60]).filter(m => Number.isInteger(m) && m > 0);
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SuperJLU//Exams//ZH', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:吉大考试', 'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE', 'TZID:Asia/Shanghai', 'BEGIN:STANDARD', 'DTSTART:19910915T020000', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0800', 'TZNAME:CST', 'END:STANDARD', 'END:VTIMEZONE',
  ];
  let count = 0, skipped = 0;
  const stamp = utc(now), sequence = Math.max(0, Math.floor((now.getTime() - Date.UTC(2026, 0, 1)) / 60_000));
  for (const e of exams) {
    const t = examTimes(e);
    if (!t || (!opts.includeFinished && t.end <= now.getTime())) { skipped++; continue; }
    count++;
    const title = '考试：' + e.name + (e.kind ? `（${e.kind}）` : '');
    const where = [e.place && e.place !== '待定' ? e.place : '', e.seat ? '座位 ' + e.seat : ''].filter(Boolean).join(' · ');
    lines.push('BEGIN:VEVENT', `UID:exam-${fnv(e.id)}@superjlu`, `DTSTAMP:${stamp}`, `SEQUENCE:${sequence}`,
      `DTSTART;TZID=Asia/Shanghai:${local(t.start)}`, `DTEND;TZID=Asia/Shanghai:${local(t.end)}`,
      `SUMMARY:${escapeText(title)}`);
    if (where) lines.push(`LOCATION:${escapeText(where)}`);
    lines.push(`DESCRIPTION:${escapeText(['由 SuperJLU 导出', e.kind ?? '', e.seat ? '座位 ' + e.seat : '', t.hasEnd ? '' : '结束时间未公布，按 2 小时占位'].filter(Boolean).join('\n'))}`, 'CATEGORIES:考试');
    for (const m of alarms) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:${trigger(m)}`, `DESCRIPTION:${escapeText(title)}`, 'END:VALARM');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { ics: lines.map(fold).join('\r\n') + '\r\n', count, skipped };
}

/** UTF-8 文本 → base64（host.file.save 的 data）。 */
export function utf8Base64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
