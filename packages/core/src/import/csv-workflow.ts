import type { AppState, Calendar, CsvInputs, CsvKind, Exam, Grade, GradeTotals, SuperJLU } from '../api.ts';
import type { GradeApp, GradeQuery } from '../grades/index.ts';
import type { TimetableSlot } from '../timetable/index.ts';
import { currentWeek, sessionsForWeek, sessionsForDay, termSessions, weekOf } from '../timetable/index.ts';
import { slotAttendance } from '../timetable/attendance.ts';
import { validDay } from '../timetable/time.ts';
import { exportIcs } from '../ics/index.ts';
import { ParseError } from '../internal.ts';
import { base64Bytes } from './bytes.ts';
import { decodeCsv } from './csv.ts';
import { examsCsv, gradesCsv, scheduleCsv } from './legacy-csv.ts';

export const csvKinds = ['schedule', 'grades', 'exams'] as const;
export const csvEnv = { schedule: 'JLU_SCHEDULE_CSV', grades: 'JLU_GRADES_CSV', exams: 'JLU_EXAMS_CSV' } as const;

function weekRanges(input: number[]) {
  const ranges: [number, number][] = [];
  for (const week of [...new Set(input)].sort((a, b) => a - b)) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] + 1 === week) last[1] = week;
    else ranges.push([week, week]);
  }
  return ranges.map(([first, last]) => first === last ? String(first) : first + '-' + last).join(',');
}

const columns = {
  schedule: ['课程', '教师', '地点', '星期', '开始节', '结束节', '周次', '教学班', '课程号', '教务调课标记'],
  grades: ['课程', '学分', '成绩', '学期', '教务绩点', '课程性质'],
  exams: ['课程', '开始', '结束', '地点', '座位号', '考试名称', '学期'],
};
function field(input: unknown) {
  const text = String(input ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
export function encodeCsv(kind: CsvKind, data: { schedule: TimetableSlot[]; grades: Grade[]; exams: Exam[] }, term?: string) {
  const rows = kind === 'schedule' ? data.schedule.map(slot => [slot.name, slot.teacher, slot.place, slot.weekday, ...slot.periods,
    weekRanges(slot.weeks), slot.classId, slot.code, slot.note === '教务标记有调课或停课' ? '是' : '']) :
    kind === 'grades' ? data.grades.map(grade => [grade.name, grade.credit, grade.scoreText, grade.term, grade.reportedPoint, grade.nature]) :
      data.exams.map(exam => [exam.name, exam.start?.slice(0, 16) ?? (exam.date ? exam.date + 'T00:00' : ''), exam.end?.slice(0, 16),
        exam.place, exam.seat, exam.kind, exam.term || term]);
  return '\uFEFF' + [columns[kind], ...rows].map(row => row.map(field).join(',')).join('\r\n') + '\r\n';
}

export function csvView(app: GradeApp, inputs: CsvInputs, firstMonday: string | undefined,
  clock: () => Date, today: () => string, compute: (grades: Grade[], query: GradeQuery) => GradeTotals): GradeApp {
  const read = (data: string) => decodeCsv(base64Bytes(data));
  const slots = inputs.schedule === undefined ? undefined : scheduleCsv(read(inputs.schedule));
  const grades = inputs.grades === undefined ? undefined : gradesCsv(read(inputs.grades));
  const exams = inputs.exams === undefined ? undefined : examsCsv(read(inputs.exams));
  if (firstMonday && (!validDay(firstMonday) || new Date(firstMonday + 'T00:00:00Z').getUTCDay() !== 1)) {
    throw new ParseError('calendar', '第一周起始日必须是有效的星期一。');
  }
  function state(): AppState {
    const current = app.state.get();
    const base = current.calendar;
    const weeks = slots?.reduce((max, slot) => Math.max(max, ...slot.weeks), 0) ?? base?.weeks ?? 0;
    const calendar: Calendar | null = firstMonday || base ? { termId: base?.termId ?? '', termName: base?.termName ?? '',
      termStart: firstMonday ?? base?.termStart ?? null, weeks: Math.max(weeks, base?.weeks ?? 0),
      source: firstMonday ? 'user' : base?.source ?? 'default' } : null;
    return { ...current, calendar, slots: slots ?? current.slots, grades: grades ?? current.grades,
      gradeSource: grades ? 'import' : current.gradeSource, exams: exams ?? current.exams,
      sync: exams ? { ...current.sync, exams: { status: 'ok', at: null } } : current.sync };
  }
  const viewSchedule: SuperJLU['schedule'] = { ...app.schedule,
    weekOf: date => weekOf(date, state().calendar?.termStart ?? null),
    currentWeek: () => currentWeek(today(), state().calendar),
    week(week) { const s = state(); return sessionsForWeek(s.slots, [], s.calendar, s.periods, week); },
    day(date) { const s = state(); return sessionsForDay(s.slots, [], s.calendar, s.periods, date); },
    attendance(query) { const s = state(); return slotAttendance(s.slots, s.calendar, s.periods, query); },
    next() {
      const s = state(), at = new Date(clock().getTime() + 8 * 3_600_000).toISOString().slice(0, 19);
      return termSessions(s.slots, s.calendar, s.periods).find(session => session.start && session.end > at) ?? null;
    },
    exportIcs(options) {
      const s = state();
      return exportIcs(termSessions(s.slots, s.calendar, s.periods), clock(), options?.reminderMinutes, s.calendar?.termId, options?.onSkipped);
    },
  };
  return { ...app, state: { ...app.state, get: state }, schedule: slots || firstMonday ? viewSchedule : app.schedule,
    grades: grades ? { ...app.grades, compute: query => compute(grades, query) } : app.grades };
}
