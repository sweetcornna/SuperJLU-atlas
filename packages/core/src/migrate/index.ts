import { flatMap } from '../compat.ts';
import type { NoticeSource, OfficialGpa, Period } from '../api.ts';
import type { HostBridge } from '../host.ts';
import type { Persist } from '../internal.ts';
import { normalizeUsername } from '../auth/credentials.ts';
import { selectAccount } from '../auth/login-commit.ts';
import { finite, restoreSchemes } from '../grades/index.ts';
import { base64Bytes, utf8 } from '../import/bytes.ts';
import { examsCsv, gradeRows, gradesCsv, scheduleCsv } from '../import/legacy-csv.ts';
import { GPA_ENDPOINT, gpaPaths } from '../jwxt/official.ts';
import { isRow, normTime, s } from '../jwxt/rows.ts';
import type { Row } from '../jwxt/rows.ts';
import type { PlanCourse, PlanNode } from '../jwxt/plan.ts';
import { blankSaved, defaultPrefs, hasLegacySchedule, STATE_KEY } from '../state.ts';
import type { SavedState, StateArchive } from '../state.ts';
import { hashText } from '../timetable/index.ts';
import type { Pattern, TimetableAdjustment } from '../timetable/index.ts';
import { readOverlay, termOverlay } from '../timetable/overlay.ts';
import type { OverlayDoc } from '../timetable/overlay.ts';
import { mondayOf, validDay } from '../timetable/time.ts';

export const MIGRATION_KEY = 'core_migration';
export interface MigrationReport {
  complete: boolean;
  at: string;
  term?: string;
  requiresLogin?: boolean;
  scheduleOwner?: string | null;
  scheduleClaimed?: true;
  imported: string[];
  skipped: string[];
  notes?: string[];
  issues: { path: string; message: string }[];
}

export interface LegacyOaFile {
  channels_items?: Record<string, {
    id: string; title?: string; dept?: string; time?: string; url?: string; top?: boolean;
    text?: string; html?: string; attachments?: { name: string; url: string }[];
  }[]>;
  pins_verified?: Record<string, boolean>;
  channels_updated?: Record<string, string>;
  updated?: string;
}
const json = (value: string): Row => {
  const parsed: unknown = JSON.parse(value);
  if (!isRow(parsed)) throw new Error('需要 JSON 对象');
  return parsed;
};
const arrayRows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(isRow) : [];
const stringList = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const data = (name: string) => 'data/' + name;
const legacyNodes = (value: unknown): PlanNode[] => flatMap(arrayRows(value), row => {
  const code = s(row.code);
  return code ? [{ code, name: s(row.name) || code, parent: s(row.parent), required: finite(row.required),
    earned: finite(row.earned), nature: s(row.nature) }] : [];
});
const legacyCourses = (value: unknown): PlanCourse[] => arrayRows(value).map(row => ({
  code: s(row.code), name: s(row.name), credit: finite(row.credit) ?? 0, hours: s(row.hours), nature: s(row.nature), category: s(row.category),
  term: s(row.term), examType: s(row.exam_type), dept: s(row.dept), group: s(row.group), groupCode: s(row.group_code),
  substituteFrom: s(row.sub_rd), substituteTo: s(row.sub_td), score: s(row.score), statusRaw: s(row.status ?? row.status_raw), selected: s(row.selected),
}));

function legacyPattern(value: unknown): Pattern | null {
  if (!isRow(value)) return null;
  const weekday = Number(value.weekday) as Pattern['weekday'], start = Number(value.start), end = Number(value.end);
  const weeks = Array.isArray(value.weeks) ? value.weeks.map(Number).filter(week => Number.isInteger(week) && week > 0) : [];
  return weekday >= 1 && weekday <= 7 && start > 0 && start <= end && weeks.length ? { weekday, periods: [start, end], weeks } : null;
}
const noticeSource = (channel: string): NoticeSource => /^\d+$/.test(channel) || !channel ? 'oa' : `college:${channel}`;

function legacyAccount(value: Row) {
  // v1 puts the last remembered account at the top and also keeps it in accounts.
  return normalizeUsername(s([value, ...arrayRows(value.accounts)].find(entry => entry.username && entry.password)?.username)) || null;
}

async function readLegacyScheduleOwner(legacy: NonNullable<HostBridge['legacy']>, report: MigrationReport) {
  const path = report.imported.find(name => name === 'credentials.enc' || name === 'credentials.json');
  if (!path) return null;
  const value = await legacy.read(path).catch(() => null);
  if (!value) return null;
  try { return legacyAccount(json(utf8(base64Bytes(value)))); }
  catch { return null; }
}

export async function recoverLegacySchedule(legacy: NonNullable<HostBridge['legacy']>, report: MigrationReport, at: string) {
  const scheduleOwner = await readLegacyScheduleOwner(legacy, report);
  return (latest: StateArchive): StateArchive => {
    const inactive = new Map(latest.inactive);
    const { account, prefs } = latest.active;
    const record = account ? inactive.get(null) : latest.active;
    if (!hasLegacySchedule(record) || record.migration.scheduleOwner !== undefined) return latest;
    const resolved = { ...record, migration: { ...record.migration, scheduleOwner } };
    if (!account) return { ...latest, active: resolved };
    inactive.set(null, resolved);
    const archive = { ...latest, inactive: [...inactive] };
    if (account.username !== scheduleOwner || latest.auth?.session.owner !== scheduleOwner) return archive;
    const selected = selectAccount(archive, scheduleOwner, prefs.route, at);
    return { ...archive, active: selected.record, inactive: [...selected.profiles] };
  };
}

export async function migrateLegacy(legacy: NonNullable<HostBridge['legacy']>, persist: Persist & {
  setIfMissing?(name: string, value: unknown): Promise<void>;
}, at: string, current?: SavedState | null,
  importLegacyOa?: (value: LegacyOaFile) => Promise<void>,
  save?: (state: SavedState, reduce: (latest: SavedState) => SavedState) => Promise<void>,
  decisions: { sessionHandled?: boolean; wasForgotten?(username: string): Promise<boolean> } = {}): Promise<{ state: SavedState; report: MigrationReport } | null> {
  if (!save) current ??= await persist.get<SavedState>(STATE_KEY);
  const previous = current?.migration ?? await persist.get<MigrationReport>(MIGRATION_KEY);
  if (previous?.complete || current && !previous) return null;
  const original = current ?? blankSaved();
  const report: MigrationReport = { complete: true, at, requiresLogin: previous?.requiresLogin, scheduleClaimed: previous?.scheduleClaimed,
    imported: previous?.imported.slice() ?? [], skipped: [], notes: previous?.notes?.slice() ?? [], issues: [] };
  const all = await legacy.list().catch(() => {
    report.issues.push({ path: '.', message: '无法读取旧版数据目录' });
    return [];
  });
  const files = new Set(all), checked = new Set(report.imported);
  const issue = (path: string) => { report.issues.push({ path, message: '无法读取或转换此文件' }); };

  async function read<T>(paths: string[], convert: (text: string, path: string) => T | Promise<T>): Promise<T | undefined> {
    const path = paths.find(item => files.has(item));
    if (!path) return undefined;
    for (const item of paths) if (files.has(item)) checked.add(item);
    if (report.imported.includes(path)) return undefined;
    try {
      const raw = await legacy.read(path);
      if (raw === null) throw new Error('文件无法读取');
      const result = await convert(utf8(base64Bytes(raw)), path);
      report.imported.push(path);
      return result;
    } catch {
      issue(path);
      return undefined;
    }
  }
  const dataJson = <T>(name: string, fn: (value: Row) => T | Promise<T>) =>
    read([data(name + '.enc'), data(name + '.json')], (text) => fn(json(text)));

  const [settings, theme, route, scheduleOwner, summary, schoolCalendar, cache, schedules, grades, periods, exams, imported, overlay, official, completion, plan, adjustment] = await Promise.all([
    dataJson('settings', row => row),
    dataJson('ui_prefs', row => ({
      theme: s(row['jlu-theme']),
      favorites: typeof row['jlu-room-favorites'] === 'string' ? stringList(JSON.parse(row['jlu-room-favorites'])) : undefined,
    })),
    read(['network-route.json'], text => s(json(text).mode)),
    read(['credentials.enc', 'credentials.json'], async text => {
      const value = json(text);
      const previous = await persist.get<Row>('credentials');
      const existing = previous ? [previous, ...arrayRows(previous.accounts)] : [];
      const legacyAccounts = Array.isArray(value.accounts) ? arrayRows(value.accounts) : [value];
      const candidates = (await Promise.all(legacyAccounts.map(async entry =>
        await decisions.wasForgotten?.(normalizeUsername(s(entry.username))) ? null : entry))).filter(entry => entry !== null);
      const unique = new Map<string, Row>();
      for (const entry of [...existing, ...candidates]) {
        const username = normalizeUsername(s(entry.username));
        if (username && entry.password && !unique.has(username)) unique.set(username, { username, password: entry.password });
      }
      const rows = [...unique.values()];
      if (rows.length) await persist.set('credentials', { ...rows[0], accounts: rows });
      return legacyAccount(value);
    }),
    dataJson('schedule_meta', row => s(row.term)),
    dataJson('calendar', row => {
      const termId = s(row.term);
      const start = s(row.first_monday) || s(row.start_date);
      return { termId, termName: termId, termStart: validDay(start) ? mondayOf(start) : null,
        weeks: finite(row.total_weeks) ?? finite(row.teaching_weeks) ?? 0, source: 'school' as const };
    }),
    dataJson('cache_meta', row => row),
    read([data('schedule.csv')], scheduleCsv),
    read([data('grades.csv')], gradesCsv),
    dataJson('periods', row => flatMap(Object.entries(row), ([key, value]): Period[] => {
      if (!Array.isArray(value)) return [];
      const n = Number(key), start = normTime(value[0]), end = normTime(value[1]);
      return Number.isInteger(n) && n > 0 && start && end ? [{ n, start, end }] : [];
    })),
    read([data('exams.csv')], examsCsv),
    dataJson('imported_grades', row => ({ name: s(row.filename), notes: stringList(row.notes), grades: gradeRows(arrayRows(row.grades)) })),
    read([data('schedule_overlay.json')], text => readOverlay(text, '')),
    dataJson('official_gpa', row => ({ source: s(row.source) || 'official', items: arrayRows(row.items).map(item => ({
      key: s(item.key), label: s(item.label), value: s(item.value),
    })) })),
    dataJson('completion', row => ({ plan: s(row.plan), totalRequired: finite(row.required) ?? 0, totalEarned: finite(row.earned) ?? 0,
      groups: legacyNodes(row.groups), fetchedAt: s(row.fetched_at) || s(row.calculated_at).replace(' ', 'T') || at })),
    dataJson('plan_courses', row => ({ courses: legacyCourses(row.courses), nodes: legacyNodes(row.tree_nodes), fetchedAt: at })),
    dataJson('schedule_adjustments', row => ({ term: s(row.term), items: arrayRows(row.items).map((item): TimetableAdjustment => ({
      id: hashText(JSON.stringify(item)), course: s(item.name), classId: s(item.jxbid), label: s(item.kind),
      old: legacyPattern(item.old), replacement: legacyPattern(item.new), place: s(item.new_location),
      teacher: s(item.new_teacher), appliedAt: s(item.applied_at),
    })) })),
  ]);
  const changes: ((state: SavedState, edited: Set<string>, term: string) => void)[] = [];
  const migrationTerm = (state: SavedState) => summary || schoolCalendar?.termId || state.migration?.term || state.term;
  await Promise.all([
    ...(decisions.sessionHandled || original.account && await decisions.wasForgotten?.(original.account.username) ? [] :
      ['session', 'session-cas', 'session-vpn', 'session-pay', 'session-ilearn', 'session-xsxk', 'session-lib']).map(key =>
      read([key + '.enc', key + '.json'], async raw => {
        const value = json(raw);
        if (!Array.isArray(value.cookies)) throw new Error('会话格式无效');
        const owner = original.account?.username;
        if (owner && normalizeUsername(s(value.username)) === owner) {
          if (await persist.get(key) === null) await persist.set(key, value);
        } else if (value.cookies.length) report.requiresLogin = true;
      })),
    read([data('gpa_endpoint.txt')], async raw => {
      const path = raw.trim();
      if (!gpaPaths.includes(path)) throw new Error('绩点路径无效');
      if (persist.setIfMissing) await persist.setIfMissing(GPA_ENDPOINT, path);
      else if (await persist.get(GPA_ENDPOINT) === null) await persist.set(GPA_ENDPOINT, path);
    }),
    dataJson('schedule_overlay.undo', row => changes.push((state, edited, legacyTerm) => {
      const term = s(row.term) || legacyTerm;
      if (state.overlayUndo || edited.has('overlay:' + term)) return;
      state.overlayUndo = { term, before: { version: 2, terms: { ...state.overlay.terms,
        [term]: [...(readOverlay(JSON.stringify({ ops: row.ops }), term).terms[term] ?? []), ...(state.overlay.terms[term] ?? [])] } } };
    })),
    dataJson('oa_source_prefs', row => changes.push((state, edited) => {
      const channels = stringList(row.order || row.enabled).map(noticeSource);
      if (!edited.has('noticeChannels') && channels.length) state.prefs.noticeChannels = [...new Set(channels)];
    })),
    dataJson('oa_subscriptions', row => changes.push((state, edited) => {
      const introduced = flatMap(arrayRows(row.rules), rule => {
        const keywords = stringList(rule.keywords), depts = stringList(rule.depts);
        if (!keywords.length) return [];
        const raw = s(rule.channel);
        const source = noticeSource(raw);
        const channel = /^\d+$/.test(raw) && raw !== '179577' ? `oa:${raw}` as const : source;
        return [{ id: s(rule.id) + '-0', keyword: keywords[0]!, keywords, depts, channel,
          sources: [source], createdAt: s(rule.created) || at }];
      });
      const subscriptions = new Map<string, SavedState['subscriptions'][number]>(introduced.filter(item => !edited.has('subscription:' + item.id)).map(item => [item.id, item]));
      for (const item of state.subscriptions) subscriptions.set(item.id, item);
      state.subscriptions = [...subscriptions.values()];
    })),
    ...['oa_notices', 'college_news'].map(key => dataJson(key, async row => {
      if (key === 'oa_notices' && importLegacyOa) return importLegacyOa(row as LegacyOaFile);
      const channels = isRow(row.channels_items) ? row.channels_items : {};
      const verified = isRow(row.pins_verified) ? row.pins_verified : {};
      const notices = flatMap(Object.entries(channels), ([channel, entries]) => arrayRows(entries).map(item => ({
        id: s(item.id), source: key === 'oa_notices' ? 'oa' as const : noticeSource(channel), title: s(item.title), dept: s(item.dept),
        publishedAt: s(item.time).replace(' ', 'T') || null, pinned: Boolean(item.top && verified[channel]), url: s(item.url), read: false, matched: [],
      })));
      changes.push(state => {
        const existing = new Map(state.notices.map(item => [item.id, item]));
        for (const notice of notices) if (notice.id && !existing.has(notice.id)) existing.set(notice.id, notice);
        state.notices = [...existing.values()];
      });
    })),
  ]);
  const [schemeKeys, schemeRules] = await Promise.all([
    dataJson('schemes', row => row), dataJson('scheme_rules', row => row),
  ]);
  report.skipped = all.filter(path => !checked.has(path));
  report.complete = !report.issues.length;
  report.term = migrationTerm(original);
  if (scheduleOwner !== undefined || previous?.scheduleOwner !== undefined) {
    report.scheduleOwner = scheduleOwner === undefined ? previous?.scheduleOwner : scheduleOwner;
  } else if (report.imported.includes(data('schedule_overlay.json'))) {
    report.scheduleOwner = await readLegacyScheduleOwner(legacy, report);
  }
  if (report.requiresLogin) {
    const note = '旧版会话的账号归属无法确认。已保留离线资料，请重新登录。';
    report.notes = [...new Set([...report.notes ?? [], note])];
  }
  function reduce(latest: SavedState): SavedState {
    if (latest.migration?.complete) return latest;
    const state = { ...latest, prefs: { ...latest.prefs } };
    const selectedRoute = route === 'webvpn' || route === 'direct' ? route :
      route === 'auto' && files.has('session-vpn.enc') ? 'webvpn' : state.prefs.route;
    const defaults = defaultPrefs();
    const edited = new Set(state.edited);
    if (!edited.has('route') && (state.prefs.route === defaults.route)) state.prefs.route = selectedRoute;
    if (!edited.has('theme') && state.prefs.theme === defaults.theme && (theme?.theme === 'light' || theme?.theme === 'dark')) state.prefs.theme = theme.theme;
    if (!edited.has('roomFavorites') && theme?.favorites && !state.prefs.roomFavorites.length) state.prefs.roomFavorites = theme.favorites;
    if (!edited.has('applyAdjustments') && state.prefs.applyAdjustments === defaults.applyAdjustments && typeof settings?.apply_adjustments === 'boolean') {
      state.prefs.applyAdjustments = settings.apply_adjustments;
    }
    const legacyTerm = migrationTerm(state);
    state.term ||= legacyTerm;
    if (validDay(s(settings?.first_monday))) {
      state.termStarts = { [legacyTerm]: mondayOf(s(settings?.first_monday)), ...state.termStarts };
    }
    const synced = (key: keyof SavedState['sync']) => Boolean(state.sync[key]?.at && state.sync[key].status !== 'error');
    if (state.term === legacyTerm) {
      if (schoolCalendar && !state.schoolCalendar) state.schoolCalendar = schoolCalendar;
      if (schedules && !state.schoolSlots.length && !synced('schedule')) state.schoolSlots = schedules;
      if (adjustment && !state.adjustments.term && !synced('adjustments')) state.adjustments = adjustment;
    }
    if (grades && !state.schoolGrades.length && !synced('grades')) state.schoolGrades = grades;
    if (periods && !state.periods.length && !synced('periods')) state.periods = periods;
    if (exams && !state.exams.length && !synced('exams')) state.exams = exams;
    if (imported && !state.imported) state.imported = imported;
    const oldOverlay = overlay && readOverlay(JSON.stringify(overlay), legacyTerm);
    function mergeOverlay(before: OverlayDoc): OverlayDoc {
      if (!oldOverlay) return before;
      const terms = { ...before.terms };
      for (const [term, ops] of Object.entries(oldOverlay.terms)) {
        const existing = termOverlay(before, term);
        if (edited.has('overlay:' + term) || Object.hasOwnProperty.call(before.terms, term) && !existing.length) continue;
        const ids = new Set(existing.map(op => op.id));
        terms[term] = [...ops.filter(op => !ids.has(op.id)), ...existing];
      }
      return { version: 2, terms };
    }
    state.overlay = mergeOverlay(state.overlay);
    if (state.overlayUndo) state.overlayUndo = { ...state.overlayUndo, before: mergeOverlay(state.overlayUndo.before) };
    if (official?.items.length && !state.officialGpa) {
      const timestamp = cache?.['official_gpa.json'];
      const fetchedAt = isRow(timestamp) ? s(timestamp.updated_at) : '';
      state.officialGpa = { ...official, fetchedAt: fetchedAt || at } satisfies OfficialGpa;
    }
    state.completion ??= completion ?? null;
    state.plan ??= plan ?? null;
    for (const change of changes) change(state, edited, legacyTerm);
    if (schemeKeys || schemeRules) {
      const imported = restoreSchemes(schemeKeys as Parameters<typeof restoreSchemes>[0], schemeRules as Parameters<typeof restoreSchemes>[1]);
      const schemes = new Map(state.schemes.map(scheme => [scheme.id, scheme]));
      for (const scheme of imported) if (!edited.has('scheme:' + scheme.id) && !schemes.has(scheme.id)) schemes.set(scheme.id, scheme);
      state.schemes = [...schemes.values()];
    }
    state.migration = report;
    return state;
  }
  const state = reduce(original);
  await (save ? save(state, reduce) : persist.set(STATE_KEY, state));
  return { state, report };
}
