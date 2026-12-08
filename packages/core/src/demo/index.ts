import type { NoticeDetail, Prefs } from '../api.ts';
import { makeGrades } from '../grades/index.ts';
import { examStatus } from '../jwxt/exam-status.ts';
import { blankSaved, moduleIds } from '../state.ts';
import type { SavedState } from '../state.ts';
import { parseWeeks, slotFrom } from '../timetable/index.ts';
import { addDays, localISO, mondayOf } from '../timetable/time.ts';
import { courses, grades, exams, gpaItems, plan, groups } from './data.ts';

const notices = [
  ['demo-library', '图书馆秋季开放时间调整', '图书馆', '主馆周一至周日 07:30 至 22:00 开放。', true],
  ['demo-electives', '本科生公共选修课补选通知', '教务处', '请在本周五前核对选课名单，并及时查看更新后的课表。', false],
  ['demo-workshop', '计算机学院开放实验室活动', '计算机学院', '本周六在实验中心举办实验室参观与项目交流活动。', false],
] as const;

export function createDemo(now: Date, prefs: Prefs): { state: SavedState; details: Map<string, NoticeDetail> } {
  const stamp = localISO(now), today = stamp.slice(0, 10);
  const start = addDays(mondayOf(today), -42);
  const year = Number(start.slice(0, 4)), term = `${year}-${year + 1}-1`;
  const details = new Map<string, NoticeDetail>(notices.map(([id, title, dept, text, pinned], i) => [id, {
    id, title, dept, source: 'oa', publishedAt: addDays(today, -i) + 'T09:00:00', pinned, url: '', read: false, matched: [],
    text, html: '<p>' + text + '</p>', attachments: [], images: [],
  }]));
  const state = blankSaved({ ...prefs, cohort: 2024 });
  state.term = term;
  state.account = { username: 'demo', name: '演示账号', studentId: '2024000001' };
  state.schoolCalendar = { termId: term, termName: term, termStart: start, weeks: 20, source: 'school' };
  state.schoolSlots = courses.map(([name, teacher, place, weekday, from, to, weeks]) =>
    slotFrom({ name, teacher, place, weekday, periods: [from, to], weeks: parseWeeks(weeks), source: 'school' }));
  state.schoolGrades = makeGrades(grades.map(([name, credit, scoreText, term]) => ({
    name, credit, scoreText, term, nature: /创新/.test(name) ? '选修' : '必修',
  })));
  state.exams = exams.map(([name, begin, finish, place, seat, kind], i) => {
    const date = addDays(today, 2 + i * 5);
    const exam = { id: 'demo-exam-' + i, name, date, start: date + 'T' + begin, end: date + 'T' + finish, place, seat, kind };
    return { ...exam, status: examStatus(exam, stamp) };
  });
  state.officialGpa = { source: 'official', items: gpaItems, fetchedAt: stamp };
  state.completion = { plan, groups, totalRequired: 165, totalEarned: 51, fetchedAt: stamp };
  state.notices = [...details.values()].map(({ html: _html, text: _text, attachments: _attachments, images: _images, ...item }) => item);
  for (const module of moduleIds) state.sync[module] = { status: 'ok', at: stamp };
  return { state, details };
}
