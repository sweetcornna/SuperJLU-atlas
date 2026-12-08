import type { AppState, Completion, Grade, LoginStep, ModuleId, ModuleStatus, NoticeDetail, Session } from '../../src/api.ts';
import type { GradeApp } from '../../src/grades/index.ts';

const modules: ModuleId[] = ['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'];
const ok: ModuleStatus = { status: 'ok', at: '2026-09-09T11:00:00' };
const math: Session = {
  slotId: 'math', date: '2026-09-09', start: '2026-09-09T08:00:00', end: '2026-09-09T09:40:00',
  week: 2, name: '数学', place: '教学楼101', teacher: '老师', periods: [1, 2], color: '#887766',
};
const grade: Grade = {
  key: 'math', legacyKey: '2026-1|数学', term: '2026-1', name: '数学', nature: '必修', category: '基础',
  credit: 3, scoreText: '90', score: 90, reportedPoint: 3.9, passFail: false,
  builtin: { postgraduate: true, scholarship: true, comprehensive: true },
};
const completion: Completion = {
  plan: '本科培养方案', totalRequired: 20, totalEarned: 3, fetchedAt: '2026-09-09T11:00:00',
  groups: [{ code: 'basic', name: '基础必修', required: 5, earned: 3, inProgress: 2,
    courses: [{ code: 'math', name: '数学', credit: 3, status: '已修', term: '2026-1' }],
    children: [{ code: 'elective', name: '基础选修', required: 2, earned: 0, inProgress: 2,
      courses: [{ code: 'art', name: '艺术', credit: 2, status: '在修' }], children: [] }] }],
};
const detail: NoticeDetail = {
  id: 'oa-1', source: 'oa', title: '图书馆通知', dept: '图书馆', publishedAt: '2026-09-09T13:00:00',
  pinned: false, url: 'https://example.test/notice', read: false, matched: ['sub-1'],
  html: '<p>正文</p>', text: '正文', attachments: [{ name: '安排', url: 'https://example.test/attachment' }], images: [],
};

export function fakeSuperJLU() {
  const calls: { method: string; args: unknown[] }[] = [];
  function record<A extends unknown[], R>(method: string, fn: (...args: A) => R) {
    return (...args: A) => {
      calls.push({ method, args });
      return fn(...args);
    };
  }

  const state: AppState = {
    ready: true, demo: false, account: { username: 'student' }, savedAccounts: ['student'],
    session: { jwxt: 'ok', vpn: 'none', checkedAt: null }, login: { step: 'idle' }, vpnLogin: { step: 'idle' },
    network: { online: true, campus: true, lastCheck: null },
    prefs: { theme: 'system', route: 'direct', gpaRule: 'jlu-2016', cohort: 2026, defaultScheme: 'comprehensive',
      applyAdjustments: true, classReminderMinutes: null, lockscreenNextClass: false, roomFavorites: [],
      noticeChannels: ['oa', 'college:cs'], updateChannel: 'off' },
    calendar: { termId: '2026-1', termName: '秋季', termStart: '2026-08-31', weeks: 20, source: 'school' },
    periods: [{ n: 1, start: '08:00', end: '08:45' }, { n: 2, start: '08:55', end: '09:40' }],
    slots: [], adjustments: [{ id: 'move', kind: 'place', course: '数学', detail: '换教室' }],
    grades: [grade, { ...grade, key: 'pass', score: null, scoreText: '通过', reportedPoint: null, passFail: true }],
    gradeSource: 'school', schemes: [
      { id: 'comprehensive', name: '所有课程', base: 'comprehensive', overrides: {}, builtin: true },
      { id: 'saved-1', name: '我的方案', base: 'comprehensive', overrides: { pass: false }, builtin: false },
    ],
    exams: [{ id: 'future', name: '考试', date: '2099-01-01', start: '2099-01-01T09:00:00',
      end: '2099-01-01T11:00:00', place: '教学楼', status: 'upcoming' }],
    officialGpa: { source: '教务', items: [{ key: 'avg', label: '平均绩点', value: '3.9' }], fetchedAt: '2026-09-09T10:00:00' },
    completion, notices: [detail, { ...detail, id: 'cs-1', source: 'college:cs', title: '学院活动', matched: [] }],
    subscriptions: [{ id: 'sub-1', keyword: '通知', sources: ['oa'], createdAt: '2026-09-09T11:00:00' }],
    sync: Object.fromEntries(modules.map(key => [key, ok])) as AppState['sync'], update: null,
  };
  const auth = (name: string) => ({
    start: record(name + '.start', async (): Promise<LoginStep> => ({ step: 'need-second-factor' })),
    sendCode: record(name + '.sendCode', async (): Promise<LoginStep> => ({ step: 'code-sent' })),
    verify: record(name + '.verify', async (): Promise<LoginStep> => ({ step: 'success', username: 'student' })),
    cancel: record(name + '.cancel', () => {}),
  });
  const app: GradeApp = {
    state: { get: () => state, subscribe: () => () => {} },
    init: record('init', async () => { state.ready = true; }),
    auth: { ...auth('auth'), check: record('auth.check', async () => state.session.jwxt),
      logout: record('auth.logout', async () => {}), forgetAccount: async () => {} },
    vpn: auth('vpn'),
    sync: { all: record('sync.all', async () => state.sync), module: record('sync.module', async key => state.sync[key]) },
    schedule: {
      weekOf: () => 2, currentWeek: () => 2, day: record('schedule.day', date => [{ ...math, date }]),
      week: record('schedule.week', () => [math]), next: record('schedule.next', () => math),
      overlay: async () => {}, exportOverlay: () => '', importOverlay: async () => ({ applied: 0, issues: [] }),
      setTermStart: async () => {}, exportIcs: record('schedule.exportIcs', () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'),
    },
    grades: {
      rules: () => [], effectiveRule: () => 'jlu-2016', pointOf: g => g.reportedPoint,
      compute: record('grades.compute', ({ scheme, rule, terms }) => ({
        rule: rule && rule !== 'auto' ? rule : 'jlu-new', scheme, terms: terms ?? 'all', credits: 3, courses: 1,
        weightedScore: 90, gpa: rule === 'reported' ? 3.9 : 4, estimatedPoints: 0, warnings: [],
        excluded: [{ key: 'pass', reason: 'pass-fail' }],
      })),
      saveScheme: async () => state.schemes[1]!, deleteScheme: async () => {},
      importFile: async () => ({ count: 0, notes: [] }), useSource: async () => {},
    },
    rooms: {
      meta: record('rooms.meta', async () => ({
        campuses: [{ id: '01', name: '前卫' }], buildings: [{ id: 'b1', name: '教学楼', campusId: '01' }],
        types: [{ id: 't1', name: '普通' }],
      })),
      query: record('rooms.query', async () => [{ id: 'r1', name: '101', building: '教学楼', campusId: '01', seats: 90, type: '普通' }]),
      day: record('rooms.day', async () => [{ roomId: 'r1', busy: [1, 2] }]),
    },
    notices: {
      channels: () => [{ id: 'oa', name: '校内通知', group: 'OA' }, { id: 'college:cs', name: '计算机学院', group: '学院' }],
      refresh: record('notices.refresh', async () => {}),
      search: record('notices.search', keyword => state.notices.filter(item => (item.title + item.dept).includes(keyword))),
      detail: record('notices.detail', async () => detail), image: async () => ({ mime: '', data: '' }), markRead: () => {},
      subscribe: record('notices.subscribe', async (keyword, sources) => ({ ...state.subscriptions[0]!, keyword, sources: sources ?? 'all' })),
      unsubscribe: record('notices.unsubscribe', async () => {}),
    },
    academic: { recalculate: async () => ({ jobId: 'job' }), job: async () => ({ state: 'done' }) },
    campus: {
      links: () => [{ id: 'lib', name: '图书馆', desc: '校园链接', url: 'https://example.test/lib', needsVpnOffCampus: true, sso: true }],
      jump: record('campus.jump', async () => ({ url: 'https://example.test/lib', viaVpn: false })),
    },
    network: {
      check: record('network.check', async () => ({ items: [{ name: '教务', ok: true, ms: 12, detail: '正常' }] })),
      setRoute: record('network.setRoute', async route => { state.prefs.route = route; }),
    },
    settings: { set: async () => {} }, demo: { enter: async () => {}, exit: async () => {} },
    update: { check: async () => null }, widgets: { publish: async () => {} },
    mcp: { handle: async () => {} }, cli: { run: async () => 0 },
  };
  return { app, calls, state };
}
