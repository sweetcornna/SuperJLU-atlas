const core = require('../vendor/core');
const { addDays, localISO, validDay, weekdayOf, mergePeriods } = require('../vendor/offline');

const weekdays = '一二三四五六日';
const iso = (now = new Date()) => localISO(now).slice(0, 10);
const firstMonday = (snapshot, monday) => monday || snapshot.first_monday || (snapshot.calendar || {}).first_monday || '';

function schedule(snapshot, monday) {
  const courses = snapshot.courses || [];
  const termStart = validDay(monday) ? monday : null;
  const weeksWithCourses = [...new Set(courses.flatMap(course => course.weeks))].sort((a, b) => a - b);
  const weeks = (snapshot.calendar || {}).total_weeks || weeksWithCourses[weeksWithCourses.length - 1] || 0;
  const calendar = { termStart, weeks };
  const periods = mergePeriods(Object.entries(snapshot.periods || {}).map(([n, [start, end]]) => ({ n: Number(n), start, end })));
  const slots = courses.map((course, i) => ({
    id: i, name: course.name, teacher: course.teacher, place: course.location, weekday: course.weekday,
    periods: [course.start, course.end], weeks: course.weeks, source: 'school', color: ''
  }));
  const present = session => ({
    ...courses[session.slotId], id: session.slotId,
    time: session.start && session.end ? session.start.slice(11, 16) + ' – ' + session.end.slice(11, 16)
      : '第 ' + session.periods.join('–') + ' 节'
  });
  const weekSessions = (week, cal = calendar) => core.sessionsForWeek(slots, [], cal, periods, week);
  return {
    periods, weeks,
    weekOf: day => core.weekOf(day, termStart),
    currentWeek: day => core.currentWeek(day, calendar),
    week(week) {
      // An undated timetable can still be browsed by week, without presenting invented dates.
      return weekSessions(week, termStart ? calendar : { ...calendar, termStart: '2000-01-03' }).map(present);
    },
    day: day => core.sessionsForDay(slots, [], calendar, periods, day).map(present),
    days(week) {
      return Array.from(weekdays, (label, i) => {
        const day = termStart ? addDays(termStart, (week - 1) * 7 + i) : '';
        return { day: i + 1, label, date: day ? Number(day.slice(5, 7)) + '/' + Number(day.slice(8)) : '' };
      });
    },
    next(now = new Date()) {
      if (!termStart) return null;
      const at = localISO(now), currentWeek = core.weekOf(at.slice(0, 10), termStart);
      for (const week of weeksWithCourses) {
        if (week < currentWeek) continue;
        let ongoing = null;
        for (const session of weekSessions(week)) {
          if (!session.start || !session.end || session.end <= at) continue;
          if (session.start > at) return upcoming(ongoing || session, !!ongoing);
          if (!ongoing || session.end < ongoing.end) ongoing = session;
        }
        if (ongoing) return upcoming(ongoing, true);
      }
      return null;
    }
  };
  function upcoming(session, ongoing) {
    return {
      ...present(session), when: ongoing ? '上课中' : session.date.slice(5) + ' ' + session.start.slice(11, 16)
    };
  }
}

function examList(exams, now = Date.now()) {
  const at = localISO(new Date(now));
  return (exams || []).map(exam => {
    // Older bookmarks represented a date-only exam as a midnight start without an end.
    const legacyDate = !exam.date && !exam.end && exam.start?.endsWith('T00:00');
    const day = !exam.start ? exam.date : legacyDate && exam.start.slice(0, 10);
    if (day) {
      const past = day < at.slice(0, 10);
      return { ...exam, past, unknown: !past, urgent: false, countdown: past ? '已结束' : '时间待定',
        dateLabel: day, sort: Date.parse(day + 'T00:00+08:00') };
    }
    const status = core.examStatus(exam, at);
    const start = exam.start && new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(exam.start) ? exam.start : exam.start + '+08:00').getTime();
    const days = Math.ceil((start - now) / 86400000);
    return { ...exam, days, past: status === 'finished', unknown: status === 'unscheduled',
      urgent: status === 'ongoing' || status === 'upcoming' && days <= 3,
      countdown: status === 'unscheduled' ? '时间待定' : status === 'finished' ? '已结束' :
        status === 'ongoing' ? '进行中' : days <= 1 ? '即将开始' : '还有 ' + days + ' 天',
      dateLabel: (exam.start || '').replace('T', '  '), sort: start || Infinity };
  }).sort((a, b) => a.sort - b.sort);
}

module.exports = { iso, firstMonday, schedule, examList, validDay, weekdayOf, weekdays };
