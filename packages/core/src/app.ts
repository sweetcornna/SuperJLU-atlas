import type { AppState, Calendar, LoginStep, ModuleId, ModuleStatus, NoticeDetail, Prefs, Session, SuperJLU, UserError } from './api.ts';
import type { HostBridge } from './host.ts';
import type { Clock, Persist, Route, SchoolClient } from './internal.ts';
import { NetworkError, ParseError, SessionExpiredError } from './internal.ts';
import { createDemo } from './demo/index.ts';
import { builtinSchemes, computeGrades, createGradeRules, fillGradeNatures, saveScheme } from './grades/index.ts';
import type { NewGpaRule } from './grades/index.ts';
import { exportIcs } from './ics/index.ts';
import { createJwxtBatch } from './jwxt/index.ts';
import type { JwxtModule, JwxtResult } from './jwxt/index.ts';
import { renderCompletion } from './jwxt/plan.ts';
import { examStatus } from './jwxt/rows.ts';
import { migrateLegacy } from './migrate/index.ts';
import type { LegacyOaFile } from './migrate/index.ts';
import { createNetwork } from './net/index.ts';
import { createNoticesModule } from './notices/index.ts';
import { createRoomsModule } from './rooms/index.ts';
import { createAcademicModule } from './academic/index.ts';
import type { AcademicSession } from './academic/index.ts';
import { createCampusModule } from './campus/index.ts';
import { createNetworkModule } from './network/index.ts';
import { createUpdateModule } from './update/index.ts';
import { createMcpHandler } from './mcp/index.ts';
import { runCli } from './cli/index.ts';
import { encodeVpnUrl } from './vpn/route.ts';
import { classNotifications } from './notify/index.ts';
import { blankSaved, createPersist, createState, createStateWriter, initialSession, moduleIds, normalizeSaved, restoreStatuses, STATE_KEY } from './state.ts';
import type { SavedState, StateArchive } from './state.ts';
import { applyAdjustments, datedAdjustments, hashText, mergePeriods, sessionsForDay, sessionsForWeek, termSessions, weekOf, currentWeek } from './timetable/index.ts';
import type { TimetableSlot } from './timetable/index.ts';
import { applyOverlay, changeOverlay, readOverlay, termOverlay } from './timetable/overlay.ts';
import { addDays, localISO, mondayOf, normalizedLocal, validDay } from './timetable/time.ts';
import { widgetSnapshot } from './widget/index.ts';
import type { WidgetStyle } from './widget/index.ts';

export interface NetworkAssembly extends Pick<SuperJLU, 'auth' | 'vpn'> {
  client: SchoolClient;
  restore(route?: Route): Promise<void>;
  session(): AppState['session'];
  username(): string | undefined;
  savedAccounts(): string[];
  setRoute(route: Route): Promise<void>;
}
export interface ModuleContext {
  client: SchoolClient;
  persist: Persist;
  clock: Clock;
  host: HostBridge;
  simulatorBase?: string;
  noticeChannels(): Prefs['noticeChannels'];
  channel(): Prefs['updateChannel'];
  termId(): string | null;
  browserVpnUrl(url: string): string;
  setRoute(route: Route): Promise<void>;
  sessionEpoch(): number;
  onCalculated(session: AcademicSession): Promise<void>;
}
export type NoticesAssembly = SuperJLU['notices'] & {
  init?(): Promise<void>;
  flush?(): Promise<void>;
  snapshot?(): Pick<AppState, 'notices' | 'subscriptions'>;
  importLegacyOa?(data: LegacyOaFile): Promise<void>;
};
export interface CoreDependencies {
  createNetwork?(host: HostBridge, persist: Persist, options: {
    now: () => Date; simulatorBase?: string; onStep(route: Route, step: LoginStep): void;
  }): NetworkAssembly;
  createNoticesModule?(context: ModuleContext): NoticesAssembly;
  createRoomsModule?(context: ModuleContext): SuperJLU['rooms'];
  createAcademicModule?(context: ModuleContext): SuperJLU['academic'];
  createCampusModule?(context: ModuleContext): SuperJLU['campus'];
  createNetworkModule?(context: ModuleContext): SuperJLU['network'];
  createUpdateModule?(context: ModuleContext): SuperJLU['update'];
}
export interface CoreOptions {
  now?: () => Date;
  simulatorBase?: string;
  client?: SchoolClient;
  dependencies?: CoreDependencies;
  newGpaRule?: NewGpaRule;
  widgetStyle?: WidgetStyle;
}
export interface SyncDiagnostics {
  /** Includes redirects, entering apps, and recovery. Shared HTTP transport has one aggregate counter. */
  http: { requests: number; totalMs: number };
  /** Calls to SchoolClient.emap per module; shared calls are attributed to their initiator. */
  emap: Partial<Record<ModuleId, number>>;
}
export type CoreApp = SuperJLU & { syncDiagnostics(): SyncDiagnostics };

const termModules = ['schedule', 'calendar', 'adjustments'] as const;
type TermModule = typeof termModules[number];
const isTermModule = (module: ModuleId): module is TermModule => termModules.some(id => id === module);

const zeroStats = () => ({ requests: 0, totalMs: 0 });
const pendingFeature = async (): Promise<never> => { throw new Error('本版本尚未装配此模块'); };
function errorFor(error: unknown): UserError {
  if (error instanceof SessionExpiredError) return { code: 'session-expired', message: error.message };
  if (error instanceof ParseError) return { code: 'parse', message: error.message };
  if (error instanceof NetworkError) {
    const code = error.kind === 'need-vpn' ? 'need-vpn' : error.kind === 'offline' || error.kind === 'dns' ? 'offline' :
      error.status === 429 ? 'rate-limited' : error.status === 403 ? 'denied' : 'school-down';
    return { code, message: error.message };
  }
  return { code: 'internal', message: error instanceof Error ? error.message : '操作未成功' };
}
function accountId(username: string): string | undefined {
  return /^(?:19|20)\d{6,}$/.test(username) ? username : undefined;
}
function inferredCohort(username: string | undefined): number | null {
  const match = /^(19\d{2}|20\d{2})\d+$/.exec(username ?? '');
  return match ? Number(match[1]) : null;
}

export function createSuperJLU(host: HostBridge, options: CoreOptions = {}): CoreApp {
  const clock: Clock = { now: options.now ?? (() => new Date()) };
  const now = () => localISO(clock.now());
  const persist = createPersist(host);
  const { store, patch } = createState();
  const dependencies: CoreDependencies = {
    createNetwork, createNoticesModule, createRoomsModule, createAcademicModule, createCampusModule, createNetworkModule, createUpdateModule,
    ...options.dependencies,
  };
  const rules = createGradeRules(options.newGpaRule);
  let saved = blankSaved(), demo: ReturnType<typeof createDemo> | undefined;
  let epoch = 0;
  let initial: Promise<void> | undefined;
  let draftNumber = 0;
  const source = () => demo?.state ?? saved;
  const copySource = () => ({ ...source() });
  const profiles = new Map<string | null, SavedState>();
  let migrationOwner: string | null | undefined;
  const archive = (): StateArchive => ({ version: 2, active: saved, inactive: [...profiles], migrationOwner });
  const writer = createStateWriter(persist, archive);
  const network = dependencies.createNetwork?.(host, persist, {
    now: clock.now, simulatorBase: options.simulatorBase,
    onStep(route, step) { if (!demo) patch(route === 'direct' ? { login: step } : { vpnLogin: step }); },
  });
  const client = options.client ?? network?.client ?? {
    get route() { return saved.prefs.route; },
    request: pendingFeature, emap: pendingFeature, rewrite: (url: string) => url, stats: zeroStats,
  };

  let cancelled: TimetableSlot[] = [];
  let baseSlots: TimetableSlot[] = [];
  let upcoming: Session[] | undefined;
  const calendar = (record: SavedState): Calendar | null => {
    const school = record.schoolCalendar?.termId === record.term || !record.term ? record.schoolCalendar : null;
    const termStart = Object.hasOwnProperty.call(record.termStarts, record.term) ? record.termStarts[record.term] : null;
    if (!record.term && !termStart && !school) return null;
    const weeks = school?.weeks || record.schoolSlots.reduce((max, slot) => slot.weeks.reduce((last, week) => Math.max(last, week), max), 0);
    return { termId: record.term || school?.termId || '', termName: school?.termName || record.term,
      termStart: termStart || school?.termStart || null, weeks, source: termStart ? 'user' : school?.source ?? 'default' };
  };
  function scheduleState(record: SavedState): Partial<AppState> {
    const dates = calendar(record);
    const items = record.adjustments.term === record.term ? record.adjustments.items : [];
    const adjusted = applyAdjustments(record.schoolSlots, record.prefs.applyAdjustments ? items : []);
    baseSlots = adjusted.slots;
    cancelled = adjusted.cancelled;
    upcoming = undefined;
    return { calendar: dates, periods: mergePeriods(record.periods), adjustments: datedAdjustments(items, dates),
      slots: applyOverlay(baseSlots, termOverlay(record.overlay, record.term)).slots };
  }
  function gradesState(record: SavedState): Partial<AppState> {
    return {
      grades: record.gradeSource === 'import' ? record.imported?.grades ?? [] : fillGradeNatures(record.schoolGrades, record.plan?.courses ?? []),
      gradeSource: record.gradeSource, importedFile: record.imported?.name, schemes: [...builtinSchemes, ...record.schemes],
    };
  }
  const refreshedExams = (record: SavedState) => {
    const at = now();
    return record.exams.map(exam => ({ ...exam, status: examStatus(exam, at) }));
  };
  function restoreView() {
    const record = source();
    patch({ ...scheduleState(record), ...gradesState(record), demo: !!demo, account: record.account, prefs: record.prefs,
      exams: refreshedExams(record), officialGpa: record.officialGpa, completion: renderCompletion(record.completion, record.plan, record.schoolGrades, record.schoolSlots),
      notices: record.notices, subscriptions: record.subscriptions, sync: record.sync });
  }

  function commit(record: SavedState, changed: Partial<AppState>): Promise<void> {
    if (demo) demo.state = record;
    else saved = record;
    patch(changed);
    return demo ? Promise.resolve() : writer.save();
  }
  const allSessions = () => upcoming ??= termSessions(store.get().slots, store.get().calendar, store.get().periods);
  let hostInfo: ReturnType<HostBridge['info']> | undefined;
  const info = () => hostInfo ??= host.info();
  let effects: Promise<void> = Promise.resolve();
  function publish() {
    const task = effects.catch(() => {}).then(async () => {
      const capabilities = (await info()).capabilities;
      const current = store.get(), instant = clock.now();
      if (!capabilities.includes('widgets') && !capabilities.includes('schedule-notifications')) return;
      const date = localISO(instant).slice(0, 10);
      const from = date + 'T00:00:00', to = addDays(date, 14) + 'T00:00:00';
      const sessions = allSessions().filter(item => item.start && item.start < to && item.end > from);
      await Promise.all([
        capabilities.includes('widgets') ? host.widget.publish(widgetSnapshot(instant, current.calendar, sessions,
          current.exams, options.widgetStyle)) : undefined,
        !current.demo && capabilities.includes('schedule-notifications') ? host.notify.schedule(classNotifications(
          sessions, current.prefs.classReminderMinutes, instant)) : undefined,
      ]);
    });
    effects = task;
    return task;
  }
  const automaticPublish = () => { void publish().catch(() => {}); };

  function invalidate() {
    epoch++;
    running.clear();
    termWork = undefined;
    syncing = undefined;
    saved = { ...saved, sync: restoreStatuses(saved.sync, now()) };
  }
  async function setSetting<K extends keyof Prefs>(key: K, value: Prefs[K]): Promise<void> {
    await init();
    if (key === 'classReminderMinutes' && value !== null && (!Number.isInteger(value) || Number(value) < 0)) throw new Error('请填写有效的提醒分钟数');
    if (key === 'cohort' && value !== null && (!Number.isInteger(value) || Number(value) < 1900 || Number(value) > 2099)) throw new Error('请填写四位入学年份');
    if (key === 'route' && !demo && value !== saved.prefs.route) {
      invalidate();
      await network?.setRoute(value as Route);
      patch({ sync: saved.sync, ...(network ? { session: network.session() } : {}) });
    }
    const record = copySource();
    record.prefs = { ...record.prefs, [key]: value };
    if (key === 'cohort') {
      record.explicitCohort = value !== null;
      if (!record.explicitCohort) record.prefs.cohort = inferredCohort(record.account?.studentId ?? record.account?.username);
    }
    const scheduleChanged = key === 'applyAdjustments';
    const writing = commit(record, { prefs: record.prefs, ...(scheduleChanged ? scheduleState(record) : {}) });
    if (scheduleChanged || key === 'classReminderMinutes' || key === 'lockscreenNextClass' || key === 'theme') automaticPublish();
    await writing;
  }
  const ctx: ModuleContext = {
    host, client, persist, clock, simulatorBase: options.simulatorBase,
    noticeChannels: () => store.get().prefs.noticeChannels,
    channel: () => store.get().prefs.updateChannel,
    termId: () => store.get().calendar?.termId || null,
    browserVpnUrl: encodeVpnUrl,
    setRoute: route => setSetting('route', route),
    sessionEpoch: () => epoch,
    async onCalculated(session) {
      const studentId = saved.account?.studentId;
      if (session.epoch !== epoch || studentId && studentId !== session.studentId) {
        throw new SessionExpiredError('jwxt', '账号或连接方式已切换');
      }
      const batch = newBatch();
      await Promise.all([startModule('completion', batch), startModule('plan', batch)]);
    },
  };
  const modules = {
    notices: dependencies.createNoticesModule?.(ctx),
    rooms: dependencies.createRoomsModule?.(ctx),
    academic: dependencies.createAcademicModule?.(ctx),
    campus: dependencies.createCampusModule?.(ctx),
    network: dependencies.createNetworkModule?.(ctx),
    update: dependencies.createUpdateModule?.(ctx),
  };
  const syncDiagnosticsValue: SyncDiagnostics = { http: zeroStats(), emap: {} };
  function capture(before: SyncDiagnostics['http'], batch: ReturnType<typeof createJwxtBatch>) {
    const after = client.stats();
    syncDiagnosticsValue.http = { requests: after.requests - before.requests, totalMs: after.totalMs - before.totalMs };
    syncDiagnosticsValue.emap = { ...batch.calls };
  }
  function newBatch() {
    return createJwxtBatch(client, persist, clock, { term: saved.term, grades: saved.schoolGrades, studentId: saved.account?.studentId });
  }

  function setTerm(record: SavedState, term: string) {
    const { '': unassigned, ...dates } = record.termStarts;
    if (unassigned !== undefined) record.termStarts = { [term]: unassigned, ...dates };
    record.term = term;
  }

  function applyResult<K extends Exclude<JwxtModule, TermModule>>(record: SavedState, module: K, value: JwxtResult[K]): Partial<AppState> {
    switch (module) {
      case 'grades': record.schoolGrades = value as JwxtResult['grades']; return gradesState(record);
      case 'exams': record.exams = value as JwxtResult['exams']; return { exams: refreshedExams(record) };
      case 'periods': record.periods = value as JwxtResult['periods']; return scheduleState(record);
      case 'officialGpa': record.officialGpa = value as JwxtResult['officialGpa']; return { officialGpa: record.officialGpa };
      case 'plan': record.plan = value as JwxtResult['plan']; return gradesState(record);
      case 'completion': record.completion = value as JwxtResult['completion']; return {};
      default: return {};
    }
  }
  function noticeSnapshot(record: SavedState): Pick<AppState, 'notices' | 'subscriptions'> {
    const snapshot = modules.notices?.snapshot?.();
    if (!snapshot) return { notices: record.notices, subscriptions: record.subscriptions };
    const all = new Map(record.notices.map(item => [item.id, item]));
    for (const item of snapshot.notices) all.set(item.id, item);
    const subscriptions = new Map(record.subscriptions.map(item => [item.id, item]));
    for (const item of snapshot.subscriptions) subscriptions.set(item.id, item);
    return { notices: [...all.values()], subscriptions: [...subscriptions.values()] };
  }
  const running = new Map<ModuleId, Promise<ModuleStatus>>();
  let syncing: Promise<AppState['sync']> | undefined;
  function expiredSession(session: AppState['session'], error: unknown, at: string) {
    return error instanceof SessionExpiredError && (error.site === 'jwxt' || error.site === 'vpn')
      ? { ...session, [error.site]: 'expired' as const, checkedAt: at } : session;
  }

  let termWork: { modules: readonly TermModule[]; result: Promise<AppState['sync']> } | undefined;
  function startTermModules(requested: readonly TermModule[], batch: ReturnType<typeof createJwxtBatch>) {
    const revision = epoch;
    const sync = { ...saved.sync };
    for (const key of requested) sync[key] = { status: 'running', at: sync[key].at };
    saved = { ...saved, sync };
    const result = Promise.resolve().then(async () => {
      const load = <K extends TermModule>(key: K) => requested.includes(key) ?
        batch.fetch[key]().then(value => ({ value }), (error: unknown) => ({ error })) : Promise.resolve(undefined);
      const [slots, dates, adjustments] = await Promise.all([load('schedule'), load('calendar'), load('adjustments')]);
      const at = now();
      if (revision !== epoch || termWork?.result !== result) {
        return { ...saved.sync, ...Object.fromEntries(requested.map(key => [key, { status: 'stale', at }])) } as AppState['sync'];
      }
      const record = { ...saved, sync: { ...saved.sync } };
      const currentTerm = (slots && 'value' in slots ? slots.value.term : '') || record.term ||
        (dates && 'value' in dates ? dates.value.termId : '') ||
        (adjustments && 'value' in adjustments ? adjustments.value.term : '');
      if (record.term !== currentTerm) {
        setTerm(record, currentTerm);
        record.schoolSlots = [];
        record.schoolCalendar = null;
        record.adjustments = { term: '', items: [] };
        for (const key of termModules) record.sync[key] = { status: 'stale', at: record.sync[key].at };
      }
      let session = store.get().session;
      for (const [key, response] of [['schedule', slots], ['calendar', dates], ['adjustments', adjustments]] as const) {
        if (!response) continue;
        if ('error' in response) {
          record.sync[key] = { status: 'error', at, error: errorFor(response.error) };
          session = expiredSession(session, response.error, at);
        } else {
          const actual = 'termId' in response.value ? response.value.termId : response.value.term;
          record.sync[key] = { status: actual === currentTerm ? 'ok' : 'stale', at };
        }
      }
      if (slots && 'value' in slots) {
        record.schoolSlots = slots.value.slots;
        if (currentTerm && termOverlay(record.overlay, '').length) record.overlay = readOverlay(JSON.stringify(record.overlay), currentTerm);
      }
      if (dates && 'value' in dates && dates.value.termId === currentTerm) record.schoolCalendar = dates.value;
      if (adjustments && 'value' in adjustments && adjustments.value.term === currentTerm) record.adjustments = adjustments.value;
      const changes = { ...scheduleState(record), sync: record.sync, session,
        completion: renderCompletion(record.completion, record.plan, record.schoolGrades, record.schoolSlots) };
      const writing = commit(record, changes);
      if (syncing) void writing.catch(() => {});
      else {
        automaticPublish();
        await writing;
      }
      return record.sync;
    }).finally(() => { if (termWork?.result === result) termWork = undefined; });
    termWork = { modules: requested, result };
    patch({ sync });
    return result;
  }

  function startModule(module: Exclude<ModuleId, TermModule>, batch: ReturnType<typeof createJwxtBatch>): Promise<ModuleStatus> {
    const pending = running.get(module);
    if (pending) return pending;
    if (demo) return Promise.resolve(demo.state.sync[module]);
    const revision = epoch;
    saved = { ...saved, sync: { ...saved.sync, [module]: { status: 'running', at: saved.sync[module].at } } };
    patch({ sync: saved.sync });
    const operation = (async (): Promise<ModuleStatus> => {
      let changes: Partial<AppState> = {}, status: ModuleStatus;
      let shouldPublish = false;
      try {
        if (module === 'notices') {
          if (!modules.notices) await pendingFeature();
          else await modules.notices.refresh();
          if (revision !== epoch) return { status: 'stale', at: now() };
          changes = noticeSnapshot(saved);
        } else {
          const result = await batch.fetch[module]();
          if (revision !== epoch) return { status: 'stale', at: now() };
          saved = { ...saved };
          changes = applyResult(saved, module, result);
          if (module === 'grades' || module === 'plan' || module === 'completion') {
            changes.completion = renderCompletion(saved.completion, saved.plan, saved.schoolGrades, saved.schoolSlots);
          }
          const { studentId, name } = batch.student();
          const account = saved.account;
          if (account && (studentId && account.studentId !== studentId || name && account.name !== name)) {
            saved.account = { ...account, studentId: studentId ?? account.studentId, name: name ?? account.name };
            if (!saved.explicitCohort) saved.prefs = { ...saved.prefs, cohort: inferredCohort(saved.account.studentId ?? account.username) };
            changes = { ...changes, account: saved.account, prefs: saved.prefs };
          }
          shouldPublish = module === 'exams' || !!changes.slots;
        }
        status = { status: 'ok', at: now() };
      } catch (error) {
        if (revision !== epoch) return { status: 'stale', at: now() };
        const at = now();
        status = { status: 'error', at, error: errorFor(error) };
        changes.session = expiredSession(store.get().session, error, at);
      }
      saved = { ...saved, sync: { ...saved.sync, [module]: status } };
      patch({ ...changes, sync: saved.sync });
      const writing = writer.save();
      if (syncing) void writing.catch(() => {});
      else {
        if (shouldPublish) automaticPublish();
        await writing;
      }
      return status;
    })().finally(() => { if (running.get(module) === operation) running.delete(module); });
    running.set(module, operation);
    return operation;
  }
  const sync: SuperJLU['sync'] = {
    async all() {
      await init();
      if (demo) return demo.state.sync;
      if (syncing) return syncing;
      const revision = epoch;
      const before = client.stats(), batch = newBatch();
      const work = Promise.resolve().then(async () => {
        await Promise.all([startTermModules(termModules, batch),
          ...moduleIds.filter(module => !isTermModule(module)).map(module => startModule(module, batch))]);
        if (revision === epoch) {
          capture(before, batch);
          await writer.flush();
          automaticPublish();
        }
        return store.get().sync;
      }).finally(() => { if (syncing === work) syncing = undefined; });
      syncing = work;
      return work;
    },
    async module(module) {
      await init();
      if (demo) return demo.state.sync[module];
      if (isTermModule(module)) {
        const revision = epoch;
        while (termWork) {
          const pending = termWork;
          const statuses = await pending.result;
          if (pending.modules.includes(module)) return statuses[module];
          if (revision !== epoch) return { status: 'stale', at: now() };
        }
        const before = client.stats(), batch = newBatch();
        const results = await startTermModules([module], batch);
        if (revision === epoch && !syncing) capture(before, batch);
        return results[module];
      }
      const pending = running.get(module);
      if (pending) return pending;
      const revision = epoch;
      const before = client.stats(), batch = newBatch();
      const result = await startModule(module, batch);
      if (revision === epoch && !syncing) capture(before, batch);
      return result;
    },
  };

  async function noticeAction<T>(fn: () => Promise<T>): Promise<T> {
    await init();
    const revision = epoch;
    const result = await fn();
    if (revision === epoch && !demo) patch(noticeSnapshot(saved));
    return result;
  }
  function selectAccount(username: string | null) {
    const previous = saved.account?.username ?? null;
    if (previous === username) return;
    if (previous !== null || profiles.size || username === null) {
      const next = profiles.get(username);
      profiles.delete(username);
      profiles.set(previous, saved);
      const prefs = { ...saved.prefs, cohort: next?.prefs.cohort ?? null,
        defaultScheme: next?.prefs.defaultScheme ?? 'comprehensive', gpaRule: next?.prefs.gpaRule ?? saved.prefs.gpaRule };
      saved = next ? { ...next, prefs } : blankSaved(prefs);
    }
    if (migrationOwner === null && previous === null && !profiles.has(null)) migrationOwner = username;
    saved = { ...saved, account: username === null ? null : saved.account ?? { username, studentId: accountId(username) } };
  }

  async function applyLogin(route: Route, action: () => Promise<LoginStep>): Promise<LoginStep> {
    await init();
    if (demo) await app.demo.exit();
    const step = await action();
    if (step.step === 'success') {
      invalidate();
      selectAccount(step.username);
      saved = { ...saved, prefs: { ...saved.prefs, route,
        cohort: saved.explicitCohort ? saved.prefs.cohort : inferredCohort(saved.account?.studentId ?? step.username) } };
      restoreView();
      automaticPublish();
      await writer.save();
    }
    if (network) patch({ session: network.session(), savedAccounts: network.savedAccounts() });
    patch(route === 'direct' ? { login: step } : { vpnLogin: step });
    return step;
  }
  const authUnavailable = async (): Promise<LoginStep> => ({ step: 'error', error: { code: 'internal', message: '登录模块尚未装配' } });
  const loginFor = (route: Route) => {
    const flow = route === 'direct' ? network?.auth : network?.vpn;
    return {
      start: (username: string, password: string, remember: boolean) => applyLogin(route, () => flow ? flow.start(username, password, remember) : authUnavailable()),
      sendCode: () => applyLogin(route, () => flow ? flow.sendCode() : authUnavailable()),
      verify: (code: string) => applyLogin(route, () => flow ? flow.verify(code) : authUnavailable()),
      cancel() { flow?.cancel(); patch(route === 'direct' ? { login: { step: 'idle' } } : { vpnLogin: { step: 'idle' } }); },
    };
  };

  function init(): Promise<void> {
    return initial ??= (async () => {
      const prior = await persist.get<SavedState | StateArchive>(STATE_KEY);
      if (prior) {
        saved = normalizeSaved(prior.version === 2 ? prior.active : prior, now());
        if (prior.version === 2) {
          for (const [username, record] of prior.inactive) profiles.set(username, normalizeSaved(record, now()));
          migrationOwner = prior.migrationOwner;
        }
      }
      if (host.legacy) {
        const active = saved.account?.username ?? null;
        const owner = migrationOwner === undefined ? active : migrationOwner;
        const target = owner === active ? (prior && saved) : profiles.get(owner);
        await migrateLegacy(host.legacy, persist, now(), target, modules.notices?.importLegacyOa, async state => {
          migrationOwner = state.account?.username ?? owner;
          if (owner === active) saved = normalizeSaved(state, now());
          else {
            profiles.delete(owner);
            profiles.set(migrationOwner, normalizeSaved(state, now()));
          }
          await persist.set(STATE_KEY, archive());
        });
      }
      await Promise.all([network?.restore(saved.prefs.route), modules.notices?.init?.()]);
      const active = network?.username();
      if (active) selectAccount(active);
      if (saved.account && !saved.explicitCohort) saved = { ...saved, prefs: { ...saved.prefs, cohort: inferredCohort(saved.account.studentId ?? saved.account.username) } };
      saved = { ...saved, ...noticeSnapshot(saved) };
      restoreView();
      patch({ ready: true, session: network?.session() ?? initialSession(), savedAccounts: network?.savedAccounts() ?? [] });
      host.on(event => {
        if (event.type === 'network') patch({ network: { ...store.get().network, online: event.online } });
        if (event.type === 'resume') {
          patch({ exams: refreshedExams(source()) });
          automaticPublish();
        }
        if (event.type === 'pause') {
          void writer.flush().catch(() => {});
          void modules.notices?.flush?.().catch(() => {});
        }
      });
      automaticPublish();
    })();
  }

  const schedule: SuperJLU['schedule'] = {
    weekOf: date => weekOf(date, store.get().calendar?.termStart ?? null),
    currentWeek: () => currentWeek(now().slice(0, 10), store.get().calendar),
    week: n => sessionsForWeek(store.get().slots, cancelled, store.get().calendar, store.get().periods, n),
    day: date => sessionsForDay(store.get().slots, cancelled, store.get().calendar, store.get().periods, date),
    next(value = now()) {
      const at = normalizedLocal(value);
      let current: Session | null = null;
      for (const item of allSessions()) {
        if (!item.start || !item.end || item.end <= at) continue;
        if (item.start > at) return current ?? item;
        if (!current || item.end < current.end) current = item;
      }
      return current;
    },
    async overlay(op) {
      await init();
      const record = copySource(), term = record.term, before = record.overlay;
      if (op.op === 'undo') {
        if (record.overlayUndo?.term !== term) throw new Error('没有可以撤销的课表修改');
        record.overlay = record.overlayUndo.before;
        record.overlayUndo = undefined;
      } else {
        const current = termOverlay(before, term);
        const seed = JSON.stringify([clock.now().getTime(), ++draftNumber, current.map(item => item.id)]);
        const id = Number.parseInt(hashText(seed), 36).toString(16).padStart(8, '0');
        const list = op.op === 'reset' ? [] : changeOverlay(current, store.get().slots, op, id);
        record.overlay = { version: 2, terms: { ...before.terms, [term]: list } };
        record.overlayUndo = { term, before };
      }
      const writing = commit(record, scheduleState(record));
      automaticPublish();
      await writing;
    },
    exportOverlay: () => JSON.stringify(source().overlay, null, 2),
    async importOverlay(raw) {
      await init();
      const record = copySource(), term = record.term;
      const imported = readOverlay(raw, term);
      const before = record.overlay;
      record.overlay = { version: 2, terms: { ...before.terms, ...imported.terms } };
      record.overlayUndo = { term, before };
      const { applied, issues } = applyOverlay(baseSlots, termOverlay(imported, term));
      const writing = commit(record, scheduleState(record));
      automaticPublish();
      await writing;
      return { applied, issues };
    },
    async setTermStart(value) {
      await init();
      if (value !== null && !validDay(value)) throw new Error('请输入有效的开学日期');
      const record = copySource();
      record.termStarts = { ...record.termStarts, [record.term]: value === null ? null : mondayOf(value) };
      const writing = commit(record, scheduleState(record));
      automaticPublish();
      await writing;
    },
    exportIcs(opts) {
      const active = store.get();
      if (!active.calendar?.termStart) throw new Error('请先设置开学日期');
      return exportIcs(allSessions(), clock.now(), opts?.reminderMinutes, active.calendar.termId);
    },
  };

  async function live<T>(operation: (() => Promise<T>) | undefined): Promise<T> {
    await init();
    if (demo) throw new Error('请退出演示模式后使用这项服务');
    return operation ? operation() : pendingFeature();
  }

  let mcpHandler: ReturnType<typeof createMcpHandler> | undefined;
  const app: CoreApp = {
    state: store,
    init,
    auth: {
      ...loginFor('direct'),
      async logout(opts) {
        await init();
        invalidate();
        await network?.auth.logout(opts);
        selectAccount(null);
        if (!demo) restoreView();
        patch({ login: { step: 'idle' }, vpnLogin: { step: 'idle' }, session: initialSession(), savedAccounts: network?.savedAccounts() ?? [] });
        automaticPublish();
        await writer.save();
      },
      async forgetAccount(username) {
        await init();
        await network?.auth.forgetAccount(username);
        patch({ savedAccounts: network?.savedAccounts() ?? [] });
      },
      async check() {
        await init();
        if (demo) return 'ok';
        if (!network) return store.get().session.jwxt;
        const before = store.get().session;
        patch({ session: { ...before, jwxt: 'checking' } });
        try {
          const jwxt = await network.auth.check();
          patch({ session: { ...network.session(), jwxt, checkedAt: now() } });
          return jwxt;
        } catch (error) {
          patch({ session: before });
          throw error;
        }
      },
    },
    vpn: loginFor('webvpn'),
    sync,
    schedule,
    grades: {
      rules: () => rules.info,
      effectiveRule: () => rules.effective(source().prefs.gpaRule, source().prefs.cohort),
      pointOf: (grade, rule) => rules.pointOf(grade, rule, source().prefs.cohort),
      compute(opts) {
        const state = store.get();
        const scheme = state.schemes.find(item => item.id === opts.scheme);
        if (!scheme) throw new Error('找不到所选成绩方案');
        return computeGrades(state.grades, scheme, opts.rule ?? app.grades.effectiveRule(), rules, state.prefs.cohort, opts.terms);
      },
      async saveScheme(input) {
        await init();
        const record = copySource();
        const existing = record.schemes.find(item => item.name === input.name.trim().slice(0, 40));
        const scheme = saveScheme(existing, store.get().grades, input.name, input.base, input.selected);
        record.schemes = [...record.schemes.filter(item => item.id !== scheme.id), scheme];
        await commit(record, gradesState(record));
        return scheme;
      },
      async deleteScheme(id) {
        await init();
        const record = copySource();
        record.schemes = record.schemes.filter(item => item.id !== id);
        if (record.prefs.defaultScheme === id) record.prefs = { ...record.prefs, defaultScheme: 'comprehensive' };
        await commit(record, { ...gradesState(record), prefs: record.prefs });
      },
      async importFile(name, base64) {
        await init();
        const revision = epoch;
      const { importBase64Grades } = await import('./import/index.ts');
      if (revision !== epoch) throw new Error('账号或模式已变更，请重新导入成绩单');
      const { grades, notes } = importBase64Grades(name, base64);
        const record: SavedState = { ...source(), gradeSource: 'import', imported: { name, notes, grades } };
        await commit(record, gradesState(record));
        return { count: grades.length, notes };
      },
      async useSource(gradeSource) {
        await init();
        const record = { ...source(), gradeSource };
        if (gradeSource === 'import' && !record.imported) throw new Error('请先导入成绩单');
        await commit(record, gradesState(record));
      },
    },
    rooms: {
      meta: () => live(modules.rooms && (() => modules.rooms!.meta())),
      query: query => live(modules.rooms && (() => modules.rooms!.query(query))),
      day: (date, building) => live(modules.rooms && (() => modules.rooms!.day(date, building))),
    },
    notices: {
      refresh: opts => noticeAction(async () => { if (!demo) await (modules.notices?.refresh(opts) ?? pendingFeature()); }),
      search(q) {
        const keyword = q.trim().toLowerCase();
        return store.get().notices.filter(item => (item.title + '\n' + item.dept).toLowerCase().includes(keyword));
      },
      async detail(id) {
        await init();
        if (demo) {
          const item = demo.details.get(id);
          if (!item) throw new Error('未找到这条通知');
          return item;
        }
        const cached = store.get().notices.find(item => item.id === id);
        return modules.notices ? modules.notices.detail(id) :
          cached ? { ...cached, html: '', text: '', attachments: [], images: [] } : pendingFeature();
      },
      image: id => !demo && modules.notices ? modules.notices.image(id) : pendingFeature(),
      markRead(id) {
        const notices = store.get().notices.map(item => item.id === id ? { ...item, read: true } : item);
        if (demo) {
          demo.state = { ...demo.state, notices };
          const detail = demo.details.get(id);
          if (detail) demo.details.set(id, { ...detail, read: true });
        } else {
          modules.notices?.markRead(id);
          saved = { ...saved, notices };
          void writer.save().catch(() => {});
        }
        patch({ notices });
      },
      subscribe: (keyword, sources) => noticeAction(() => !demo && modules.notices ? modules.notices.subscribe(keyword, sources) : pendingFeature()),
      unsubscribe: id => noticeAction(async () => {
        if (demo) return;
        if (!saved.subscriptions.some(item => item.id === id) || modules.notices?.snapshot?.().subscriptions.some(item => item.id === id)) {
          await (modules.notices?.unsubscribe(id) ?? pendingFeature());
        }
        saved = { ...saved, subscriptions: saved.subscriptions.filter(item => item.id !== id) };
        await writer.save();
      }),
      channels: () => modules.notices?.channels() ?? [{ id: 'oa', name: '校内通知', group: '学校' }],
    },
    academic: {
      recalculate: confirm => live(modules.academic && (() => modules.academic!.recalculate(confirm))),
      job: id => live(modules.academic && (() => modules.academic!.job(id))),
    },
    campus: {
      links: () => modules.campus?.links() ?? [],
      jump: id => live(modules.campus && (() => modules.campus!.jump(id))),
    },
    network: {
      async check() {
        await init();
        const result = !demo && modules.network ? await modules.network.check() : { items: [] };
        if (result.items.length) patch({ network: { online: store.get().network.online, campus: result.items.some(item => item.ok), lastCheck: now() } });
        return result;
      },
      setRoute: route => setSetting('route', route),
    },
    settings: { set: setSetting },
    demo: {
      async enter() {
        await init();
        if (demo) return;
        invalidate();
        demo = createDemo(clock.now(), saved.prefs);
        restoreView();
        patch({ session: initialSession(), login: { step: 'idle' }, vpnLogin: { step: 'idle' }, update: null });
        await publish();
      },
      async exit() {
        await init();
        if (!demo) return;
        epoch++;
        demo = undefined;
        restoreView();
        patch({ session: network?.session() ?? initialSession() });
        await publish();
      },
    },
    update: {
      async check() {
        await init();
        const update = !demo && source().prefs.updateChannel !== 'off' && modules.update ? await modules.update.check() : null;
        patch({ update });
        return update;
      },
    },
    widgets: { publish },
    mcp: {
      handle(message) {
        mcpHandler ??= createMcpHandler(app);
        return mcpHandler(message);
      },
    },
    cli: { run: (argv, io) => runCli(app, argv, io) },
    syncDiagnostics: () => ({ http: { ...syncDiagnosticsValue.http }, emap: { ...syncDiagnosticsValue.emap } }),
  };
  return app;
}
