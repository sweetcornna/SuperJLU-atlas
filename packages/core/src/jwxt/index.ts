import type { Calendar, Exam, Grade, ModuleId, OfficialGpa, Period, UserError } from '../api.ts';
import type { Clock, Persist, SchoolClient } from '../internal.ts';
import { NetworkError, ParseError } from '../internal.ts';
import type { ArchivedTerm, SavedState, TermSyncTimes } from '../state.ts';
import { splitSchoolSlots } from '../timetable/index.ts';
import type { TimetableAdjustment, TimetableSlot } from '../timetable/index.ts';
import { readOverlay, termOverlay } from '../timetable/overlay.ts';
import { localISO } from '../timetable/time.ts';
import { inExamTermBoundary, precedingTerm, validTerm } from './exam-boundary.ts';
import { pendingExam } from './exam-status.ts';
import { fetchOfficial, unavailable } from './official.ts';
import type { EmapCall } from './official.ts';
import { normalizePlan, parseCompletion, planNodes } from './plan.ts';
import type { CompletionData, PlanData } from './plan.ts';
import { examStatus, isRow, parseAdjustment, parseCampusAdjustment, parseCalendar, parseCourse, parseExam, parseGrades, parsePeriods, s } from './rows.ts';
import type { Row } from './rows.ts';

const path = (app: string, suffix: string) => '/jwapp/sys/' + app + '/' + suffix + '.do';
const gradeQuery = JSON.stringify([
  ['SFYX', '是否有效', '1', '是'], ['SHOWMAXCJ', '显示最高成绩', '0', '否'],
].map(([name, caption, value, value_display]) => ({ name, caption, linkOpt: 'AND', builderList: 'cbl_m_List', builder: 'm_value_equal', value, value_display })));
const present = <T>(row: T | null): row is T => row !== null;
const bio = { pageSize: 10, pageNumber: 1 };

interface Block { rows: Row[]; total: number }
function block(payload: unknown, key: string): Block {
  const raw = isRow(payload) && isRow(payload.datas) ? payload.datas[key] : null;
  if (!isRow(raw) || !Array.isArray(raw.rows)) throw new ParseError(key, '教务返回的数据格式无法识别');
  const rows = raw.rows.filter(isRow);
  return { rows, total: Number(raw.totalSize ?? raw.totalCount ?? raw.total ?? raw.rows.length) };
}

export interface JwxtResult {
  schedule: { term: string; slots: TimetableSlot[] };
  grades: Grade[];
  exams: Exam[];
  calendar: Calendar;
  periods: Period[];
  officialGpa: OfficialGpa;
  completion: CompletionData;
  plan: PlanData;
  adjustments: { term: string; items: TimetableAdjustment[] };
}
export type JwxtModule = keyof JwxtResult;
export type TermSelection = { value: string; unconfirmed?: true };
type TermModule = 'schedule' | 'calendar' | 'adjustments' | 'exams';
export type TermResult<K extends TermModule> = { value: JwxtResult[K] } | { error: unknown };
type TermResponses = { [K in TermModule]: TermResult<K> | undefined } & {
  previousExams?: TermResult<'exams'> & { term: string };
};
function previousExamTerm(record: SavedState, current: string, calendar: Calendar | null | undefined, at: string): string | undefined {
  const previous = precedingTerm(current);
  if (!previous) return;
  const oldExams = previous === record.term ? record.exams : record.history?.[previous]?.exams ?? [];
  const day = at.slice(0, 10);
  const knownTerm = record.examTerm ?? record.term;
  if (inExamTermBoundary(current, day, calendar?.termStart, knownTerm) ||
      oldExams.some(exam => pendingExam(examStatus(exam, at), exam.date, day))) return previous;
}

export function saveTermHistory(record: SavedState, term: string, updates: ArchivedTerm, syncedAt: TermSyncTimes) {
  const previous = record.history?.[term];
  record.history = { ...record.history, [term]: { ...previous, ...updates, syncedAt: { ...previous?.syncedAt, ...syncedAt } } };
}

export function applyTermData(record: SavedState, updates: ArchivedTerm) {
  const { term } = record;
  if (updates.schedule?.term === term) {
    record.schoolSlots = updates.schedule.slots;
    if (term && termOverlay(record.overlay, '').length) record.overlay = readOverlay(JSON.stringify(record.overlay), term);
  }
  if (updates.calendar?.termId === term) record.schoolCalendar = updates.calendar;
  if (updates.adjustments?.term === term) record.adjustments = updates.adjustments;
  if (updates.exams) record.exams = updates.exams;
}

function switchTerm(record: SavedState, term: string) {
  const archived = record.history?.[term];
  if (record.term) saveTermHistory(record, record.term, {
    ...((record.termSyncedAt?.schedule || record.schoolSlots.length) && { schedule: { term: record.term, slots: record.schoolSlots } }),
    ...(record.schoolCalendar && { calendar: record.schoolCalendar }),
    ...(record.adjustments.term === record.term && { adjustments: record.adjustments }),
    ...((record.termSyncedAt?.exams || record.exams.length) && { exams: record.exams }),
  }, record.termSyncedAt ?? {});
  const { '': unassigned, ...dates } = record.termStarts;
  if (unassigned !== undefined) record.termStarts = { [term]: unassigned, ...dates };
  if (record.edited?.includes('overlay:')) record.edited = record.edited.map(key => key === 'overlay:' ? 'overlay:' + term : key);
  record.term = term;
  record.schoolSlots = archived?.schedule?.slots ?? [];
  record.schoolCalendar = archived?.calendar ?? null;
  record.adjustments = archived?.adjustments ?? { term: '', items: [] };
  record.exams = archived?.exams ?? [];
  record.termSyncedAt = archived?.syncedAt ?? {};
  if (record.examTerm === term) record.examTerm = undefined;
  for (const key of ['schedule', 'calendar', 'adjustments', 'exams'] as const) {
    if (key === 'exams' && record.examTerm) continue;
    const at = record.termSyncedAt[key];
    record.sync[key] = { status: at ? 'ok' : 'stale', at: at ?? null };
  }
}

export function applyTermSync(record: SavedState, term: TermSelection | { error: unknown }, responses: TermResponses, at: string,
  examsOnly: boolean, archiveOnly: boolean, coversToday: () => boolean, errorFor: (error: unknown) => UserError): boolean {
  const { schedule, calendar, adjustments, exams, previousExams } = responses;
  const entries = [['schedule', schedule], ['calendar', calendar], ['adjustments', adjustments], ['exams', exams]] as const;
  const responseTerm = (value: JwxtResult[TermModule]) => 'termId' in value ? value.termId
    : 'term' in value ? value.term : 'value' in term ? term.value : '';
  const archive = (target: string) => {
    const updates: ArchivedTerm = {}, syncedAt: TermSyncTimes = {};
    for (const [key, response] of entries) {
      if (!response || 'error' in response || responseTerm(response.value) !== target) continue;
      Object.assign(updates, { [key]: response.value });
      if ('value' in term && !term.unconfirmed) syncedAt[key] = at;
    }
    if (Object.keys(updates).length) saveTermHistory(record, target, updates, syncedAt);
  };
  if (archiveOnly && 'value' in term) {
    archive(term.value);
    return false;
  }

  record.sync = { ...record.sync };
  const receivedTerm = 'value' in term && entries.some(([, response]) => response && 'value' in response) ? term.value : '';
  const unconfirmed = 'unconfirmed' in term && term.unconfirmed;
  const confirmedSchedule = schedule && 'value' in schedule && schedule.value.term === receivedTerm && !unconfirmed;
  const maySwitch = !examsOnly && (confirmedSchedule || !record.term || !schedule && !coversToday());
  const currentTerm = maySwitch && receivedTerm ? receivedTerm : record.term;
  if (receivedTerm && currentTerm !== receivedTerm) archive(receivedTerm);
  if (record.term !== currentTerm) switchTerm(record, currentTerm);

  record.termSyncedAt = { ...record.termSyncedAt };
  for (const [key, response] of entries) {
    if (!response) continue;
    // A calendar read to check the exam boundary can populate the archive without changing the timetable's sync status.
    if (examsOnly && key === 'calendar' && ('error' in response || response.value.termId !== currentTerm)) continue;
    if ('error' in response) {
      record.sync[key] = { status: 'error', at, error: errorFor(response.error) };
    } else {
      const actual = responseTerm(response.value);
      const confirmed = !unconfirmed && (actual === currentTerm || key === 'exams');
      if (confirmed && actual === currentTerm) record.termSyncedAt[key] = at;
      if (confirmed && key === 'exams') record.examTerm = actual === currentTerm ? undefined : actual;
      record.sync[key] = { status: confirmed ? 'ok' : 'stale', at,
        ...(unconfirmed && { error: { code: 'school-down', message: '当前学期未确认，已按上次学期刷新' } }) };
    }
  }
  applyTermData(record, {
    ...(schedule && 'value' in schedule && { schedule: schedule.value }),
    ...(calendar && 'value' in calendar && { calendar: calendar.value }),
    ...(adjustments && 'value' in adjustments && { adjustments: adjustments.value }),
    ...(exams && 'value' in exams && receivedTerm === currentTerm && { exams: exams.value }),
  });
  if (previousExams) {
    const { term: previous } = previousExams;
    if ('value' in previousExams) {
      if (record.term === previous) {
        record.exams = previousExams.value;
        record.termSyncedAt.exams = at;
      } else saveTermHistory(record, previous, { exams: previousExams.value }, { exams: at });
    } else if (exams && 'value' in exams) {
      const error = errorFor(previousExams.error);
      record.sync.exams = { status: 'error', at, error: { ...error, message: '上学期考试更新失败：' + error.message } };
    }
  }
  return true;
}

export function createJwxtBatch(client: SchoolClient, persist: Persist, clock: Clock, cached: { term?: string; requestedTerm?: string; grades?: Grade[]; studentId?: string; shareTerm?: (fetch: () => Promise<TermSelection>) => Promise<TermSelection> } = {}) {
  const calls: Partial<Record<ModuleId, number>> = {};
  const now = () => localISO(clock.now());
  const callFor = (owner: ModuleId): EmapCall => (app, endpoint, form) => {
    calls[owner] = (calls[owner] ?? 0) + 1;
    return client.emap(app, endpoint, form);
  };
  const load = async (owner: ModuleId, app: string, action: string, key: string, form?: Record<string, string | number>) =>
    block(await callFor(owner)(app, path(app, action), form), key);
  async function optional<T>(operation: Promise<T>, fallback: T): Promise<T> {
    try { return await operation; } catch (error) {
      if (!unavailable(error)) throw error;
      return fallback;
    }
  }
  const empty: Block = { rows: [], total: 0 };
  let termRequest: Promise<TermSelection> | undefined;
  function term(owner: ModuleId): Promise<TermSelection> {
    if (cached.requestedTerm) return Promise.resolve({ value: cached.requestedTerm });
    const read = async (): Promise<TermSelection> => {
      const value = cached.term ?? '';
      const backup = validTerm(value) ? { value, unconfirmed: true as const } : undefined;
      try {
        const list = await optional(load(owner, 'wdkb', 'modules/jshkcb/dqxnxq', 'dqxnxq'), empty);
        const reported = s(list.rows[0]?.DM);
        if (validTerm(reported)) return { value: reported };
        if (backup) return backup;
        throw new ParseError('calendar', '教务未返回当前学期');
      } catch (error) {
        if (backup && error instanceof NetworkError && ['timeout', 'offline', 'dns', 'tls'].includes(error.kind)) return backup;
        throw error;
      }
    };
    return termRequest ??= cached.shareTerm ? cached.shareTerm(read) : read();
  }

  let planRequest: Promise<Row> | undefined, completionRequest: Promise<Row> | undefined;
  const personPlan = (owner: ModuleId) => planRequest ??= optional(load(owner, 'xsfacx', 'modules/pyfacxepg/grpyfacx', 'grpyfacx'), empty)
    .then(response => response.rows[0] ?? {});
  const completionSummary = (owner: ModuleId) => completionRequest ??= optional(
    load(owner, 'xywccx', 'modules/xywccx/cxxsscfa', 'cxxsscfa', { SCLBDM: '04', '*order': '-CZSJ' }), empty)
    .then(response => response.rows[0] ?? {});
  let student: { studentId?: string; name?: string } = {};
  async function context(owner: ModuleId, details: boolean) {
    const [summary, plan] = await Promise.all([completionSummary(owner), personPlan(owner)]);
    const rows: Row[] = details ? [plan, summary] : [summary, plan];
    const get = (key: string) => rows.map(row => s(row[key])).find(Boolean) ?? '';
    if (details && (!get('XH') || !get('PYFADM') || !get('BYNJDM'))) {
      const [info, schoolPlan] = await Promise.all([
        optional(load(owner, 'xywccx', 'modules/xywccx/cxxsjbxx', 'cxxsjbxx', bio), empty),
        optional(load(owner, 'xywccx', 'modules/xywccx/cxscfa', 'cxscfa', bio), empty),
      ]);
      rows.splice(1, 0, info.rows[0] ?? {}, schoolPlan.rows[0] ?? {});
    }
    const studentId = get('XH'), name = get('XM');
    student = { studentId: studentId || student.studentId, name: name || student.name };
    return { summary, plan, xh: studentId || cached.studentId || '', planCode: get('PYFADM'), year: get('BYNJDM') || '-', kind: get('SCLBDM') || '04' };
  }
  async function pages(owner: ModuleId, app: string, action: string, key: string, args: Record<string, string | number>, pageSize = 200): Promise<Row[]> {
    const first = await load(owner, app, action, key, { ...args, pageSize, pageNumber: 1 });
    // v1 refuses unfiltered, campus-wide responses.
    if (!Number.isSafeInteger(first.total) || first.total < 0 || first.total > 2000) throw new ParseError(key, '教务返回的数据量超出个人查询范围');
    const rows: Row[] = [];
    const gradeIds = new Set<string>();
    function append(items: Row[]) {
      for (const row of items) {
        const id = owner === 'grades' ? s(row.WID) : '';
        if (id && gradeIds.has(id)) throw new ParseError(key, '教务返回的成绩分页含有重复记录');
        if (id) gradeIds.add(id);
        rows.push(row);
      }
    }
    append(first.rows);
    for (let pageNumber = 2; rows.length < first.total; pageNumber++) {
      const next = await load(owner, app, action, key, { ...args, pageSize, pageNumber });
      if (!next.rows.length) throw new ParseError(key, '教务返回的分页数据不完整');
      append(next.rows);
    }
    return rows;
  }

  let gradeRequest: Promise<Grade[]> | undefined;
  function grades() {
    return gradeRequest ??= (async () => {
      const fields = { '*order': '-XNXQDM,-KCH,-KXH' };
      const first = await pages('grades', 'cjcx', 'modules/cjcx/xscjcx', 'xscjcx', { ...fields, querySetting: gradeQuery }, 1000);
      return parseGrades(first.length ? first : await pages('grades', 'cjcx', 'modules/cjcx/xscjcx', 'xscjcx', { ...fields, querySetting: '[]' }, 1000));
    })();
  }

  async function examsForTerm(xnxq: string) {
    const params = { XNXQDM: xnxq, '*order': '-KSRQ,-KSSJMS' };
    const owner = 'exams', app = 'studentWdksapApp';
    const data = await optional(load(owner, app, 'WdksapController/cxxsksap', 'cxxsksap', { requestParamStr: JSON.stringify(params) }), null) ??
      await load(owner, app, 'modules/wdksap/wdksap', 'wdksap', params);
    const at = now();
    return data.rows.map(row => parseExam(row, s(row.XNXQDM) || xnxq)).filter(present).map(exam => ({ ...exam, status: examStatus(exam, at) }));
  }

  const fetch: { [K in JwxtModule]: () => Promise<JwxtResult[K]> } = {
    async schedule() {
      const { value: xnxq } = await term('schedule');
      const data = await load('schedule', 'wdkb', 'modules/xskcb/cxxszhxqkb', 'cxxszhxqkb', { XNXQDM: xnxq });
      return { term: xnxq, slots: splitSchoolSlots(data.rows.map(parseCourse).filter(present)) };
    },
    grades,
    async exams() {
      const { value: xnxq } = await term('exams');
      return examsForTerm(xnxq);
    },
    async calendar() {
      const { value } = await term('calendar');
      const split = value.lastIndexOf('-');
      const response = await load('calendar', 'wdkb', 'modules/xskcb/cxxljc', 'cxxljc', { XN: value.slice(0, split), XQ: value.slice(split + 1) });
      const calendar = parseCalendar(response.rows[0] ?? {}, value);
      if (!calendar) throw new ParseError('calendar', '校历缺少学期开始日期');
      return calendar;
    },
    async periods() {
      const response = await load('periods', 'wdkb', 'modules/jshkcb/jc', 'jc');
      const periods = parsePeriods(response.rows);
      if (!periods.length) throw new ParseError('periods', '节次时间为空或格式无法识别');
      return periods;
    },
    officialGpa: () => fetchOfficial(callFor('officialGpa'), persist, now, async () => {
      const plan = await personPlan('officialGpa');
      return { xh: s(plan.XH) || cached.studentId || '', term: cached.term };
    }, () => gradeRequest ?? Promise.resolve(cached.grades ?? [])),
    async completion() {
      const owner = 'completion';
      const info = await context(owner, false);
      if (!Object.keys(info.plan).length && !Object.keys(info.summary).length) throw new ParseError(owner, '学业完成与培养方案均为空');
      const group = info.xh && info.planCode && Object.keys(info.summary).length ? await optional(
        load(owner, 'xywccx', 'modules/xywccx/cxscfakz', 'cxscfakz', {
          XH: info.xh, PYFADM: info.planCode, BYNJDM: info.year, SCLBDM: info.kind,
        }), empty) : empty;
      return parseCompletion(info.summary, info.plan, group.rows, now());
    },
    async plan() {
      const owner = 'plan', info = await context(owner, true);
      if (!info.planCode) throw new ParseError(owner, '教务未返回培养方案编号');
      const querySetting = JSON.stringify([{ name: 'PYFADM', value: info.planCode, linkOpt: 'AND', builder: 'equal' }]);
      const tree = optional(pages(owner, 'xsfacx', 'modules/pyfacxepg/kzcx', 'kzcx', { querySetting }), []);
      const courses = async () => {
        const basic = info.xh ? await optional(pages(owner, 'xywccx', 'modules/xywccx/cxscfakzkc', 'cxscfakzkc', {
          XH: info.xh, PYFADM: info.planCode, BYNJDM: info.year, SCLBDM: info.kind,
        }), []) : [];
        return basic.length ? basic : pages(owner, 'jwpubapp', 'modules/pyfa/kzkccx', 'kzkccx', { PYFADM: info.planCode }, 500);
      };
      const [rows, nodes] = await Promise.all([courses(), tree]);
      const plan = { courses: normalizePlan(rows), nodes: planNodes(nodes), fetchedAt: now() };
      if (!plan.courses.length && !plan.nodes.length) throw new ParseError(owner, '教务未返回培养方案课程明细，已保留原缓存');
      return plan;
    },
    async adjustments() {
      const { value } = await term('adjustments');
      const [personal, campus] = await Promise.all([
        load('adjustments', 'wdkb', 'modules/xskcb/xsdkkc', 'xsdkkc', { XNXQDM: value, '*order': '-SQSJ' }),
        optional(load('adjustments', 'wdkb', 'modules/jshkcb/cxztdkjl', 'cxztdkjl', { XNXQDM: value }), empty),
      ]);
      return { term: value, items: [...personal.rows.map(parseAdjustment), ...campus.rows.map(parseCampusAdjustment)].filter(present) };
    },
  };

  async function fetchTermModules(requested: readonly TermModule[], selection: TermSelection | { error: unknown },
    pending: Map<string, Promise<TermResult<TermModule>>>, state: () => SavedState | undefined): Promise<TermResponses> {
    function loadTerm<K extends TermModule>(target: string, key: K, read: () => Promise<JwxtResult[K]>): Promise<TermResult<K>> {
      const id = JSON.stringify([target, key]);
      const waiting = pending.get(id);
      if (waiting) return waiting as Promise<TermResult<K>>;
      const task = read().then(value => ({ value }), (error: unknown) => ({ error }))
        .finally(() => { if (pending.get(id) === task) pending.delete(id); });
      pending.set(id, task);
      return task;
    }
    function load<K extends TermModule>(key: K): Promise<TermResult<K> | undefined> {
      if (!requested.includes(key)) return Promise.resolve(undefined);
      if ('error' in selection) return Promise.resolve({ error: selection.error });
      return loadTerm(selection.value, key, fetch[key]);
    }
    const checkPrevious = requested.includes('exams') && 'value' in selection && !selection.unconfirmed;
    const record = checkPrevious ? state() : undefined;
    const cachedCalendar = checkPrevious && record
      ? selection.value === record.term ? record.schoolCalendar : record.history?.[selection.value]?.calendar
      : undefined;
    const calendarTask = checkPrevious && record && !cachedCalendar?.termStart && !requested.includes('calendar')
      ? loadTerm(selection.value, 'calendar', fetch.calendar) : load('calendar');
    const previousTask = checkPrevious
      ? calendarTask.then(async result => {
        const record = state();
        if (!record) return;
        const calendar = result && 'value' in result ? result.value : cachedCalendar;
        const previous = previousExamTerm(record, selection.value, calendar, now());
        if (previous) return { ...await loadTerm(previous, 'exams', () => examsForTerm(previous)), term: previous };
      }) : undefined;
    const [schedule, calendar, adjustments, exams, previousExams] = await Promise.all([
      load('schedule'), calendarTask, load('adjustments'), load('exams'), previousTask,
    ]);
    return { schedule, calendar, adjustments, exams, previousExams };
  }
  return { fetch, term, fetchTermModules, calls, student: () => student };
}
