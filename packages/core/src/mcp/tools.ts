import type { GpaRuleId, NoticeItem, RoomSort, SuperJLU } from '../api.ts';
import { checkArguments, choice, flag, integer, required, shape, string, stringMap, strings, ToolError } from './schema.ts';
import type { Fields, Tool } from './schema.ts';
import { queryNotices, resolveNoticeChannel } from '../notices/channels.ts';
import { attendance } from '../timetable/attendance.ts';
import { searchRooms } from '../rooms/search.ts';
import { selectPlanCourses } from '../jwxt/plan.ts';
import { examRows } from '../jwxt/exams-view.ts';
import { array, bool, completion, dateValue, either, groupsOf, int, nil, num, page, pageOf, paging, past, periodRange, shanghaiDate, sliceText, str } from './views.ts';

const text = (a: Fields, name: string, fallback = '') => (a[name] as string | undefined) ?? fallback;
const number = (a: Fields, name: string, fallback = 0) => (a[name] as number | undefined) ?? fallback;
const today = { date: string('北京时间，默认今天', '2026-09-09', 10) };
const week = integer('教学周，从 1 开始', 2, 1, 53);
const weekday = integer('星期一为 1，星期日为 7', 3, 1, 7);
const term = string('学期代码，留空表示全部学期', '2026-1');
const scheme = string('方案 ID 或名称，可用 gpa_schemes 查看', 'comprehensive');
const rule = choice('换算规则，auto 按入学年级选用，省略则使用 App 设置', 'auto', 'jlu-2016', 'jlu-new', 'reported');
const campus = required(string('校区代码，可用 list_campuses 查看', '01'));
const keyword = string('标题或单位关键词', '图书馆');
const refresh = flag('是否显式联网刷新选定栏目，默认只读缓存');
const session = shape({ slotId: str, date: either(str, nil), start: str, end: str, week: int, name: str, place: str,
  teacher: str, periods: array(int), color: str, adjusted: shape({ kind: str, detail: str }) }, ['adjusted']);
const grade = shape({ key: str, legacyKey: str, term: str, name: str, code: str, nature: str, category: str,
  credit: num, scoreText: str, score: either(num, nil), reportedPoint: either(num, nil), passFail: bool,
  retake: either(str, nil), builtin: shape({ postgraduate: bool, scholarship: bool, comprehensive: bool }) }, ['code', 'retake']);
const totals = shape({ rule: str, scheme: str, terms: either(str, array(str)), credits: num, courses: int,
  weightedScore: either(num, nil), gpa: either(num, nil), estimatedPoints: int, warnings: array(str),
  warningsTruncated: bool, excluded: pageOf(shape({ key: str, reason: str })) });
const state = shape({ jwxt: str, vpn: str, checkedAt: either(str, nil), needs_login: bool });
const noticeFields = { id: str, source: str, title: str, dept: str, publishedAt: either(str, nil),
  pinned: bool, url: str, read: bool };
const notice = shape(noticeFields);
const attachment = shape({ name: str, url: str });
const image = shape({ id: str, url: str });
const noticeRow = ({ id, source, title, dept, publishedAt, pinned, url, read }: NoticeItem) =>
  ({ id, source, title, dept, publishedAt, pinned, url, read });
const channel = shape({ id: str, name: str, group: str });
const listChannels = (app: SuperJLU) => app.notices.channels();
const link = shape({ id: str, name: str, desc: str, url: str, needsVpnOffCampus: bool, sso: bool });
const placement = shape({ date: str, periods: array(int), place: str }, ['place']);
const loginHint = '请先在 App 登录或运行 superjlu sync。';

function requireGrades(app: SuperJLU) {
  const snapshot = app.state.get();
  if (snapshot.grades.length === 0 && snapshot.sync.grades.status !== 'ok' && snapshot.gradeSource === 'school') {
    throw new ToolError('本地暂无成绩。' + loginHint);
  }
  return snapshot;
}

function compute(app: SuperJLU, a: Fields) {
  const { prefs, schemes } = requireGrades(app);
  const selected = text(a, 'scheme', prefs.defaultScheme);
  const id = schemes.find(s => s.id === selected)?.id ?? schemes.find(s => s.name === selected)?.id
    ?? new Map([['保研', 'postgraduate'], ['奖学金', 'scholarship'], ['全部', 'comprehensive'], ['所有', 'comprehensive']]).get(selected);
  if (!id) throw new ToolError('找不到绩点方案，请用 gpa_schemes 查看可用的方案。');
  if (a.term && a.terms) throw new ToolError('term 和 terms 任选一个。');
  const terms = a.terms as string[] | undefined ?? (a.term ? [text(a, 'term')] : undefined);
  const range = a.rule === 'auto' ? app.grades.rules().find(r => r.id === 'jlu-new')?.cohorts : undefined;
  let applied = a.rule as GpaRuleId | undefined;
  if (a.rule === 'auto') {
    applied = prefs.gpaRule === 'auto' ? app.grades.effectiveRule()
      : range && prefs.cohort !== null && prefs.cohort >= (range.from ?? -Infinity) && prefs.cohort <= (range.to ?? Infinity)
        ? 'jlu-new' : 'jlu-2016';
  }
  const result = app.grades.compute({ scheme: id, rule: applied, terms });
  const warnings = page(result.warnings, { limit: 10 });
  return { ...result, warnings: warnings.items, warningsTruncated: warnings.nextOffset !== null, excluded: page(result.excluded, a) };
}

function search(app: SuperJLU, query: string, source: string) {
  return app.notices.search(query).filter(item => !source || item.source === source);
}

export function toolsFor(app: SuperJLU): Map<string, Tool> {
  const entries: Tool[] = [];
  function add(name: string, description: string, properties: Tool['properties'], outputSchema: Fields, run: Tool['run'], openWorld = false) {
    entries.push({ name, description, properties, outputSchema, run, openWorld });
  }
  const day = (query: Parameters<typeof attendance>[1], args: Fields) => {
    const { date, items } = attendance(app, query);
    return { date, ...page(items, args) };
  };
  add('courses_today', '查询北京时间今天的课表。 Today’s classes.', paging, pageOf(session, { date: str }),
    a => day({ date: shanghaiDate() }, a));
  add('courses_on_day', '按日期或教学周和星期查询课表。 Classes on a given day.',
    { date: string('北京时间的日期', '2026-09-09', 10), week, weekday, ...paging }, pageOf(session, { date: either(str, nil) }), a => {
      if (a.date !== undefined) {
        if (a.week !== undefined || a.weekday !== undefined) throw new ToolError('日期和教学周查询方式任选一个。');
        dateValue(text(a, 'date'));
        return day({ date: text(a, 'date') }, a);
      }
      if (a.week === undefined || a.weekday === undefined) throw new ToolError('请提供日期，或同时提供 week 和 weekday。');
      return day({ week: number(a, 'week'), weekday: number(a, 'weekday') }, a);
    });
  add('courses_in_week', '查询指定教学周，默认本周。 Weekly timetable.', { week, ...paging },
    pageOf(session, { week: either(int, nil) }), a => {
      const n = a.week as number | undefined ?? app.schedule.currentWeek();
      return { week: n, ...page(n === null ? [] : attendance(app, { week: n }).items, a) };
    });
  add('next_class', '查询下一节课。 Next class.', {}, shape({ session: either(session, nil) }),
    () => ({ session: page([app.schedule.next()]).items[0] ?? null }));
  add('list_grades', '列出已同步或已导入的成绩。 List grades.', { term, ...paging }, pageOf(grade, { source: str }), a => {
    const s = requireGrades(app);
    return { source: s.gradeSource, ...page(s.grades.filter(g => !a.term || g.term === a.term), a) };
  });
  add('gpa_schemes', '列出内置和自定义绩点方案。 List GPA schemes.', paging,
    pageOf(shape({ id: str, name: str, base: either(str, nil), builtin: bool })),
    a => page(app.state.get().schemes.map(({ id, name, base, builtin }) => ({ id, name, base, builtin })), a));
  const gpaArgs = { scheme, rule, term, terms: strings('按多个学期筛选，不与 term 同用', '2026-1', 20), ...paging };
  add('compute_gpa', '按方案、学期和换算规则计算加权绩点。 Compute GPA.', gpaArgs, totals, a => compute(app, a));
  add('compute_gpa_with_scheme', '按指定方案计算加权均分和绩点。 Compute GPA with a named scheme.',
    { ...gpaArgs, scheme: required(scheme) }, totals, a => compute(app, a));
  add('official_gpa', '查看上次同步的教务官方绩点。 Official registrar GPA.', paging,
    pageOf(shape({ key: str, label: str, value: str }), { source: str, fetchedAt: str }),
    a => {
      const gpa = app.state.get().officialGpa;
      if (!gpa) throw new ToolError('本地暂无官方绩点。' + loginHint);
      return { source: gpa.source, fetchedAt: gpa.fetchedAt, ...page(gpa.items, a) };
    });
  add('exams', '查看考试时间、地点及倒计时。 Exam schedule and countdown.',
    { include_past: past, ...paging }, pageOf(shape({ id: str, name: str, date: either(str, nil), start: either(str, nil),
      end: either(str, nil), place: str, seat: str, kind: str, status: str, minutesUntil: either(int, nil), countdown: str }, ['seat', 'kind'])),
    a => {
      const s = app.state.get();
      if (!s.exams.length && s.sync.exams.status !== 'ok') throw new ToolError('本地暂无考试数据。' + loginHint);
      return page(examRows(s.exams, a.include_past === true), a);
    });
  add('academic_progress', '查看学业完成和各课组还差的学分。 Academic progress.', paging,
    pageOf(shape({ code: str, name: str, parent: either(str, nil), required: num, earned: num, inProgress: num, missing: num }),
      { plan: str, totalRequired: num, totalEarned: num, fetchedAt: str }), a => {
      const data = completion(app);
      const { plan, totalRequired, totalEarned, fetchedAt } = data;
      const rows = groupsOf(data).map(
        ({ group: { code, name, required, earned, inProgress }, parent }) =>
          ({ code, name, parent, required, earned, inProgress, missing: Math.max(0, required - earned) }));
      return { plan: sliceText(plan, 0, 1024), totalRequired, totalEarned, fetchedAt, ...page(rows, a) };
    });
  add('plan_courses', '查看本地培养方案课程，支持学期、修读状态及课组筛选。 Degree plan courses.',
    { status: string('修读状态，如已修或在修', '已修'), term, group: string('课组名称', '基础'), nature: string('课程性质或类别', '必修'), ...paging },
    pageOf(shape({ code: str, name: str, credit: num, status: str, term: str, score: str, group: str, groupCode: str,
      nature: str, category: str, hours: str, examType: str, dept: str, substituteFrom: str, substituteTo: str },
    ['term', 'score', 'nature', 'category', 'hours', 'examType', 'dept', 'substituteFrom', 'substituteTo'])), a => {
      const data = completion(app);
      const query = { status: text(a, 'status'), term: text(a, 'term'), group: text(a, 'group'), nature: text(a, 'nature') };
      return page(app.plan?.courses(query) ?? selectPlanCourses(data.groups, query), a);
    });
  add('timetable_adjustments', '查看已同步的调课、停课或补课记录。 Timetable adjustments.', paging,
    pageOf(shape({ id: str, kind: str, course: str, detail: str, from: placement, to: placement }, ['from', 'to']),
      { auto_apply: bool, synced: bool }), a => {
      const s = app.state.get();
      return { auto_apply: s.prefs.applyAdjustments, synced: s.sync.adjustments.status === 'ok', ...page(s.adjustments, a) };
    });
  const campusSchema = shape({ id: str, name: str });
  add('list_campuses', '列出空教室查询的校区代码。 List campuses.', paging, pageOf(campusSchema),
    async a => page((await app.rooms.meta()).campuses, a), true);
  add('list_buildings', '列出某校区的楼栋代码。 List buildings.', { campus, ...paging },
    pageOf(shape({ id: str, name: str, campusId: str })), async a => page((await app.rooms.meta()).buildings.filter(b => b.campusId === a.campus), a), true);
  add('list_room_types', '列出教室类型代码。 List room types.', paging, pageOf(campusSchema),
    async a => page((await app.rooms.meta()).types, a), true);
  add('free_rooms', '按校区、日期和节次查询空教室，使用已保存的教务会话。 Find available rooms.',
    { campus, ...today, week, weeks: string('教学周列表或范围', '1-3,5'), weekday, periods: string('节次范围，默认 1-2', '3-4', 5),
      building: string('楼栋代码，多个用逗号分隔', 'b1'), room_type: string('教室类型代码或名称', '普通'),
      seat_min: integer('最少普通座位数', 40, 0, Number.MAX_SAFE_INTEGER),
      seat_max: integer('最多普通座位数', 120, 0, Number.MAX_SAFE_INTEGER),
      exam_seat_min: integer('最少考试座位数', 40, 0, Number.MAX_SAFE_INTEGER),
      exam_seat_max: integer('最多考试座位数', 120, 0, Number.MAX_SAFE_INTEGER),
      extra: stringMap('元数据筛选字段'), sort: choice('排序字段', 'name', 'building', 'seats', 'exam_seats', '-name', '-building', '-seats', '-exam_seats'),
      exclude_special: flag('排除专用教室'), ...paging },
    pageOf(shape({ id: str, name: str, building: str, campusId: str, seats: either(num, nil), type: str,
      freeUntilPeriod: either(int, nil), examSeats: either(int, nil) }, ['freeUntilPeriod', 'examSeats']),
    { date: either(str, nil), dates: array(str) }), async a => {
      if (a.week !== undefined && a.weeks !== undefined) throw new ToolError('week 和 weeks 任选一个。');
      const weeks = a.weeks as string | undefined ?? (a.week === undefined ? undefined : String(a.week));
      if (a.date !== undefined && weeks !== undefined) throw new ToolError('日期和教学周任选一个。');
      const date = weeks === undefined ? text(a, 'date', shanghaiDate()) : undefined;
      const buildingIds = text(a, 'building').split(',').map(s => s.trim()).filter(Boolean);
      const query = { date, weeks, weekday: a.weekday as number | undefined, periods: periodRange(text(a, 'periods', '1-2')),
        campusId: text(a, 'campus'), buildingIds: buildingIds.length ? buildingIds : undefined,
        minSeats: a.seat_min as number | undefined, maxSeats: a.seat_max as number | undefined,
        minExamSeats: a.exam_seat_min as number | undefined, maxExamSeats: a.exam_seat_max as number | undefined,
        roomType: text(a, 'room_type') || undefined, extra: a.extra as Record<string, string> | undefined, sort: a.sort as RoomSort | undefined,
        excludeSpecial: a.exclude_special as boolean | undefined };
      const result = await (app.rooms.search?.(query) ?? searchRooms(app.rooms, app.state.get().calendar?.termStart ?? null, query));
      return { date: result.results.length === 1 ? result.results[0]!.date : null, dates: result.results.map(row => row.date), ...page(result.items, a) };
    }, true);
  const searchArgs = { keyword, ...paging };
  add('search_notices', '搜索已缓存的 OA 和学院通知。 Search cached notices.',
    { ...searchArgs, source: string('栏目 ID，可用 notice_channels 查看', 'college:cs') }, pageOf(notice),
    a => page(search(app, text(a, 'keyword'), text(a, 'source')).map(noticeRow), a));
  add('notice_channels', '列出 OA 和学院栏目。 List notice channels.', paging, pageOf(channel),
    a => page(listChannels(app), a));
  add('notice_detail', '读取通知正文与附件，正文可分页。 Read a notice and its attachments.',
    { id: required(string('通知 ID，来自 search_notices 等列表', 'oa-1', 1024)),
      text_offset: integer('正文字数偏移，单位是 UTF-16，首段为 0', 0, 0, Number.MAX_SAFE_INTEGER), ...paging },
    shape({ ...noticeFields, text: str, textLength: int, nextTextOffset: either(int, nil), attachments: pageOf(attachment), images: pageOf(image) }),
    async a => {
      const detail = await app.notices.detail(text(a, 'id'));
      const offset = number(a, 'text_offset');
      const body = sliceText(detail.text, offset, 4000);
      const end = offset + body.length;
      return { ...page([noticeRow(detail)]).items[0], text: body, textLength: detail.text.length,
        nextTextOffset: end < detail.text.length ? end : null, attachments: page(detail.attachments, a), images: page(detail.images, a) };
    }, true);
  add('oa_notices', '查询校内 OA 通知，默认只读缓存。 List OA notices.',
    { ...searchArgs, category: string('校内通知栏目 ID 或名称', '179577'), refresh }, pageOf(notice), async a => {
      const channel = resolveNoticeChannel(app, text(a, 'category'));
      if (channel.startsWith('college:')) throw new ToolError('学院通知请使用 college_notices。');
      return page((await queryNotices(app, { channel, keyword: text(a, 'keyword'), refresh: a.refresh === true })).map(noticeRow), a);
    }, true);
  add('college_notices', '列出学院栏目，或查询某个学院的通知。 List college channels or notices.',
    { ...searchArgs, college: string('学院栏目 ID 或名称，如 college:cs', '计算机'), refresh },
    { type: 'object', ...either(pageOf(channel, { kind: { const: 'channels' } }), pageOf(notice, { kind: { const: 'notices' } })) }, async a => {
      const channels = listChannels(app).filter(c => c.id.startsWith('college:'));
      const college = text(a, 'college');
      if (!college) return { kind: 'channels', ...page(channels, a) };
      const channel = resolveNoticeChannel(app, college, true);
      const rows = await queryNotices(app, { channel, keyword: text(a, 'keyword'), refresh: a.refresh === true });
      return { kind: 'notices', ...page(rows.map(noticeRow), a) };
    }, true);
  add('oa_new_matches', '查看已记录的订阅命中，按命中时间筛选。 Saved subscription matches.',
    { since: string('北京时间起点，如 2026-09-09T08:00:00', '2026-09-09T08:00:00', 19), ...paging },
    pageOf(shape({ ...noticeFields, matched: array(str), ruleId: str, matchedAt: str, keywordsHit: array(str) },
      ['ruleId', 'matchedAt', 'keywordsHit']), { rules: array(shape({ id: str, keyword: str, createdAt: str,
        sources: either(str, array(str)), keywords: array(str), depts: array(str), channel: str }, ['keywords', 'depts', 'channel'])) }), async a => {
      const since = text(a, 'since');
      if (since) {
        dateValue(since.slice(0, 10));
        if (!/^.{10}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(since)) {
          throw new ToolError('since 须为北京时间 YYYY-MM-DDTHH:MM:SS。');
        }
      }
      const rules = app.state.get().subscriptions;
      const matches = await app.notices.matches?.(since);
      const rows = matches?.map(item => ({ ...noticeRow(item), matched: item.matched, ruleId: item.ruleId,
        matchedAt: item.matchedAt, keywordsHit: item.keywordsHit })) ??
        search(app, '', 'oa').filter(item => item.matched.length && !since)
          .map(item => ({ ...noticeRow(item), matched: item.matched }));
      return { rules, ...page(rows, a) };
    });
  add('campus_links', '列出校园服务链接与 WebVPN 提示。 List campus links.', paging, pageOf(link),
    a => page(app.campus.links(), a));
  const localStatus = () => {
    const s = app.state.get().session;
    return { ...s, needs_login: s.jwxt === 'none' || s.jwxt === 'expired' };
  };
  add('sessions_status', '查看各站点的本地会话状态。 Local campus session status.', {},
    shape({ jwxt: str, vpn: str, checkedAt: either(str, nil), needs_login: bool,
      sites: array(shape({ id: str, name: str, state: str, checkedAt: either(str, nil) })) }, ['sites']),
    () => ({ ...localStatus(), ...(app.sessions && { sites: app.sessions.list() }) }));
  add('session_status', '查看教务是否需要重新登录。 Check local sign-in status.', {}, state, localStatus);
  return new Map(entries.map(tool => [tool.name, tool]));
}

export async function executeTool(tool: Tool, args: Fields) {
  try {
    checkArguments(tool, args);
    const structuredContent = await tool.run(args);
    return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
  } catch (error) {
    const message = error instanceof Error ? error.message : '查询失败，请在 App 中查看状态。';
    return toolFailure(sliceText(message, 0, 1024));
  }
}

export function toolFailure(message: string) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}
