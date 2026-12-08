import { flatMap, fromEntries } from '../compat.ts';
import type { Exam } from '../api.ts';
import { finite, makeGrades } from '../grades/index.ts';
import { s } from '../jwxt/rows.ts';
import type { Row } from '../jwxt/rows.ts';
import { hashText, parseWeeks, slotFrom } from '../timetable/index.ts';
import type { TimetableSlot } from '../timetable/index.ts';
import { validDay } from '../timetable/time.ts';
import { parseCsv } from './csv-rows.ts';

const csvRows = (text: string): Row[] => {
  const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/, ''));
  if (!header?.includes('课程')) throw new Error('找不到课程列');
  return flatMap(rows, row => row.some(Boolean) ? [fromEntries(header.map((label, i) => [label, row[i] ?? '']))] : []);
};
export const gradeRows = (rows: Row[]) => makeGrades(flatMap(rows, row => {
  const name = s(row.name ?? row.课程);
  return name ? [{ name, term: s(row.term ?? row.学期), nature: s(row.nature ?? row.课程性质), credit: finite(row.credit ?? row.学分) ?? 0,
    scoreText: s(row.score ?? row.成绩), reportedPoint: finite(row.jw_point ?? row.教务绩点) }] : [];
}));

export const scheduleCsv = (text: string) => flatMap(csvRows(text), (row): TimetableSlot[] => {
      const name = s(row.课程), weekday = Number(row.星期) as TimetableSlot['weekday'];
      const start = Number(row.开始节), end = Number(row.结束节), weeks = parseWeeks(s(row.周次));
      return name && weekday >= 1 && weekday <= 7 && start > 0 && start <= end && weeks.length ? [slotFrom({
        name, weekday, periods: [start, end], weeks, teacher: s(row.教师), place: s(row.地点) || '待定',
        source: 'school', classId: s(row.教学班) || undefined, code: s(row.课程号) || undefined,
        note: row.教务调课标记 === '是' ? '教务标记有调课或停课' : undefined,
      })] : [];
    });

export const examsCsv = (text: string) => flatMap(csvRows(text), (row): Exam[] => {
      const name = s(row.课程), rawStart = s(row.开始), end = s(row.结束) || null;
      const date = validDay(rawStart.slice(0, 10)) ? rawStart.slice(0, 10) : null;
      const start = date && (end || !rawStart.endsWith('T00:00')) ? rawStart : null;
      const place = s(row.地点), seat = s(row.座位号), kind = s(row.考试名称);
      return name ? [{ name, start, end, date, place, seat, kind, term: s(row.学期) || undefined, status: start ? 'upcoming' : 'unscheduled',
        id: hashText(JSON.stringify([name, date, start, place, seat])) }] : [];
    });

export const gradesCsv = (text: string) => gradeRows(csvRows(text));
