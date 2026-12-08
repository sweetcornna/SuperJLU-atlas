import type { Session } from '../api.ts';
import { hashText, sessionKey } from '../timetable/index.ts';

const escapeText = (text: string): string => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
  .replace(/[\\;,]/g, '\\$&').replace(/\r\n|[\r\n]/g, '\\n');
const timestamp = (value: string): string => value.replace(/[:-]/g, '');
function fold(line: string): string {
  let bytes = 0;
  let result = '';
  for (const char of line) {
    const code = char.codePointAt(0)!;
    const width = code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    if (bytes + width > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += char;
    bytes += width;
  }
  return result;
}

export function exportIcs(sessions: Session[], now: Date, reminderMinutes = 15, term = '', onSkipped?: (session: Session) => void): string {
  if (!Number.isInteger(reminderMinutes) || reminderMinutes < 0) throw new Error('请填写有效的提醒分钟数');
  const stamp = timestamp(now.toISOString().replace(/\.\d+Z$/, 'Z'));
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SuperJLU//CN', 'X-WR-CALNAME:吉大课表', 'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE', 'TZID:Asia/Shanghai', 'BEGIN:STANDARD', 'DTSTART:19910915T020000', 'TZOFFSETFROM:+0900',
    'TZOFFSETTO:+0800', 'TZNAME:CST', 'END:STANDARD', 'END:VTIMEZONE',
  ];
  const occurrences = new Map<string, number>();
  for (const session of sessions) {
    if (session.adjusted?.kind === 'cancelled') continue;
    if (!session.start || !session.end) { onSkipped?.(session); continue; }
    const identity = sessionKey(session);
    const ordinal = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, ordinal);
    const key = JSON.stringify([term, identity, ordinal]);
    const localDate = (value: string) => timestamp(value.length === 16 ? value + ':00' : value);
    lines.push(
      'BEGIN:VEVENT', `UID:${hashText(key)}-${hashText([...key].reverse().join(''))}@jlu-toolkit`, `DTSTAMP:${stamp}`,
      `DTSTART;TZID=Asia/Shanghai:${localDate(session.start)}`, `DTEND;TZID=Asia/Shanghai:${localDate(session.end)}`,
      `SUMMARY:${escapeText(session.name)}`, `LOCATION:${escapeText(session.place)}`,
      `DESCRIPTION:${escapeText(`教师 ${session.teacher}｜第${session.week}周 第${session.periods.join('-')}节`)}`,
    );
    if (reminderMinutes) lines.push('BEGIN:VALARM', `TRIGGER:-PT${reminderMinutes}M`, 'ACTION:DISPLAY', 'DESCRIPTION:上课提醒', 'END:VALARM');
    lines.push('END:VEVENT');
  }
  return lines.concat('END:VCALENDAR', '').map(fold).join('\r\n');
}
