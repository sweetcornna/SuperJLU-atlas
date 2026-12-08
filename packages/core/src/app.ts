import { fromEntries } from './compat.ts';
import type { AppState, Calendar, CsvInputs, LoginStep, ModuleId, ModuleStatus, Prefs, Session, SessionSite, Store, SuperJLU, UserError } from './api.ts';
import type { HostBridge } from './host.ts';
import type { Clock, Persist, Route, SchoolClient } from './internal.ts';
import { NetworkError, ParseError, SessionExpiredError } from './internal.ts';
import type { createDemo } from './demo/index.ts';
import { builtinSchemes, computeGrades, createGradeRules, fillGradeNatures, saveScheme } from './grades/index.ts';
import type { GradeApp, GradeQuery, NewGpaRule } from './grades/index.ts';
import { exportIcs } from './ics/index.ts';
import type { createJwxtBatch } from './jwxt/index.ts';
import type { JwxtModule, JwxtResult, TermSelection } from './jwxt/index.ts';
import { renderCompletion, selectPlanCourses } from './jwxt/plan-view.ts';
import { examStatus } from './jwxt/exam-status.ts';
import type { LegacyOaFile } from './migrate/index.ts';
import { clearSessionSite, createNetwork } from './net/assembly.ts';
import type { NetworkChange, NetworkCommit } from './net/assembly.ts';
import { normalizeUsername } from './auth/credentials.ts';
import { emptySession } from './auth/sessions.ts';
import { sessionSiteIds } from './auth/sites.ts';
import { noticeCatalog, noticeChannels, noticeMatchesText, noticeSource } from './notices/channels.ts';
import type { createNoticesModule, NoticeCache } from './notices/index.ts';
import type { createRoomsModule } from './rooms/index.ts';
import { ROOM_META_KEY } from './rooms/meta-key.ts';
import type { createAcademicModule } from './academic/index.ts';
import type { AcademicSession } from './academic/index.ts';
import { createCampusModule } from './campus/index.ts';
import type { createNetworkModule } from './network/index.ts';
import type { createUpdateModule } from './update/index.ts';
import type { createMcpHandler } from './mcp/index.ts'; // MCP/CLI 按需加载：浏览器包不含（ESM 拆块，IIFE/CJS 内联）
import { encodeVpnUrl } from './vpn/route.ts';
import { blankSaved, createPersist, createState, createStateWriter, initialSession, moduleIds, normalizeSaved, replayCredentials, restoreStatuses, STATE_KEY, stateWriterId, staleWrite, waitForStateWrites } from './state.ts';
import type { ArchivedTerm, CoreState, SavedState, StateArchive, StateGuard, TermSyncTimes } from './state.ts';
import { applyAdjustments, datedAdjustments, hashText, mergePeriods, sessionsForDay, sessionsForWeek, termSessions, weekOf, currentWeek } from './timetable/index.ts';
import { attending, slotAttendance } from './timetable/attendance.ts';
import type { TimetableSlot } from './timetable/index.ts';
import { applyOverlay, changeOverlay, overlayEdits, readOverlay, termOverlay } from './timetable/overlay.ts';
import { localISO, mondayOf, normalizedLocal, validDay } from './timetable/time.ts';
import type { WidgetStyle } from './widget/index.ts';

export interface NetworkAssembly extends Pick<SuperJLU, 'auth' | 'vpn' | 'sessions'> {
  client: SchoolClient;
  restore(route?: Route, owner?: string | null, advance?: boolean): Promise<void>;
  records?(): NonNullable<StateArchive['auth']>;
  fence?(): void;
  installCredentials?(credentials: NonNullable<StateArchive['auth']>['credentials']): void;
  installSession?(session: NonNullable<StateArchive['auth']>['session']): void;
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
  onCalculated(session: AcademicSession): Promise<string | void>;
}
export type NoticesAssembly = SuperJLU['notices'] & {
  init?(): Promise<void>;
  flush?(): Promise<void>;
  snapshot?(): Pick<AppState, 'notices' | 'subscriptions'>;
  importLegacyOa?(data: LegacyOaFile): Promise<void>;
};
export interface CoreDependencies {
  createNetwork?(host: HostBridge, persist: Persist, options: {
    now: () => Date; simulatorBase?: string; onStep(route: Route, step: LoginStep): void; commit: NetworkCommit;
    credentialRevision(username: string): string | undefined;
    sessionFence(site?: SessionSite): string;
  }): NetworkAssembly;
  createNoticesModule?(context: ModuleContext): NoticesAssembly;
  createRoomsModule?(context: ModuleContext): SuperJLU['rooms'] & { reloadMeta?(): Promise<void> };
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
  mcpCsv?: CsvInputs;
  mcpFiles?: { getEnv(name: string): string | undefined; readFile(path: string): Promise<string>; };
}
export interface SyncDiagnostics {
  /** Includes redirects, entering apps, and recovery. Shared HTTP transport has one aggregate counter. */
  http: { requests: number; totalMs: number };
  /** Calls to SchoolClient.emap per module; shared calls are attributed to their initiator. */
  emap: Partial<Record<ModuleId, number>>;
}
export type CoreApp = Omit<GradeApp, 'state'> & { state: Store<CoreState>; syncDiagnostics(): SyncDiagnostics };

const termModules = ['schedule', 'calendar', 'adjustments', 'exams'] as const;
const legacyMigrationDone = 'legacy_migration_done';
// A preference per account makes concurrent forgets additive with the frozen prefs API.
const legacyForgottenKey = (username: string) => 'legacy_forgotten_' + hashText(username) + '_' + hashText([...username].reverse().join(''));
type TermModule = typeof termModules[number];
const isTermModule = (module: ModuleId): module is TermModule => termModules.some(id => id === module);

const idleStep = { step: 'idle' } as const;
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
  return assembleApp(host, options);
}

function assembleApp(host: HostBridge, options: CoreOptions, getDemo?: () => ReturnType<typeof createDemo> | undefined): CoreApp {
  const readOnly = getDemo !== undefined;
  const clock: Clock = { now: options.now ?? (() => new Date()) };
  const now = () => localISO(clock.now());
  let hostInfo: ReturnType<HostBridge['info']> | undefined;
  const info = () => hostInfo ??= host.info();
  let storeCas: Promise<boolean> | undefined;
  const hasCas = () => storeCas ??= info().then(value => {
    const multiInstanceSafe = value.capabilities.includes('store-cas');
    patch({ persistence: { ...store.get().persistence, multiInstanceSafe,
      warning: multiInstanceSafe ? undefined : '该宿主不支持多实例安全写入' } });
    return multiInstanceSafe;
  });
  const disk = createPersist(host.store, hasCas);
  const persist: Persist = readOnly ? { get: disk.get, set: async () => {}, delete: async () => {} } : disk;
  const { store, patch } = createState();
  const dependencies: CoreDependencies = {
    createNetwork, createCampusModule,
    createNetworkModule(context) {
      let module: Promise<ReturnType<typeof createNetworkModule>> | undefined;
      return { check: async () => {
        module ??= import('./network/index.ts').then(m => m.createNetworkModule(context));
        return (await module).check();
      }, setRoute: context.setRoute };
    },
    createUpdateModule(context) {
      let module: Promise<ReturnType<typeof createUpdateModule>> | undefined;
      return { check: async () => {
        module ??= import('./update/index.ts').then(m => m.createUpdateModule(context));
        return (await module).check();
      } };
    },
    createAcademicModule(context) {
      let module: Promise<ReturnType<typeof createAcademicModule>> | undefined;
      const load = () => module ??= import('./academic/index.ts').then(m => m.createAcademicModule(context));
      return { recalculate: async confirm => (await load()).recalculate(confirm), job: async id => (await load()).job(id) };
    },
    ...(readOnly ? undefined : options.dependencies),
  };
  const rules = createGradeRules(options.newGpaRule);
  let saved = blankSaved(), demo: ReturnType<typeof createDemo> | undefined;
  let epoch = 0;
  let storageGeneration = 0;
  let initial: Promise<void> | undefined;
  let pendingReset: AppState['storageReset'];
  let pendingStateChange = false;
  let resetting: Promise<void> | undefined;
  let draftNumber = 0;
  const draftOwner = stateWriterId();
  const loginGeneration = { direct: 0, webvpn: 0 };
  const loginTarget: Partial<Record<Route, string>> = {};
  let checking: { generation: number; result: Promise<AppState['session']['jwxt']> } | undefined;
  const source = () => demo?.state ?? saved;
  const copySource = () => ({ ...source() });
  let profiles = new Map<string | null, SavedState>();
  let migrationOwner: string | null | undefined;
  let authRecords: StateArchive['auth'];
  let auxiliary: StateArchive['auxiliary'];
  let credentialRevisions: StateArchive['credentialRevisions'];
  let sessionClearRevisions: StateArchive['sessionClearRevisions'];
  const sessionFence = (site?: SessionSite, snapshot = archive()) => {
    const { storageGeneration, sessionClearRevisions: cleared } = snapshot;
    return JSON.stringify([storageGeneration ?? 0, site && site !== 'jwxt'
      ? cleared?.[site] : [cleared?.jwxt, cleared?.cas,
        site === undefined || snapshot.active.prefs.route === 'webvpn' ? cleared?.vpn : undefined]]);
  };
  const forgetRevision = (username: string, snapshot: StateArchive) =>
    Object.hasOwnProperty.call(snapshot.credentialRevisions ?? {}, username) ? snapshot.credentialRevisions![username] : '';
  const credentialRevision = (username: string) => sessionFence() + ':' + forgetRevision(username, archive());
  function jwxtGuard(): StateGuard {
    const original = archive(), username = original.active.account?.username ?? '';
    const token = sessionFence('jwxt', original), forgotten = forgetRevision(username, original);
    return (latest = archive()) => token === sessionFence('jwxt', latest) && forgotten === forgetRevision(username, latest) &&
      original.active.account?.username === latest.active.account?.username && original.active.prefs.route === latest.active.prefs.route;
  }
  let legacyMigrationBlocked = false;
  let legacySessionHandled = false;
  let forgotten: string[] = [];
  let storageReset: AppState['storageReset'];
  let storageResetAcknowledged = false;
  const legacyRecords = new Map<string, unknown>();
  const legacySessionKeys = new Set(['session', 'session-cas', 'session-vpn', 'session-pay', 'session-ilearn', 'session-xsxk', 'session-lib']);
  const archive = (): StateArchive => ({ version: 2, active: saved, inactive: [...profiles], migrationOwner,
    auth: authRecords, auxiliary, storageGeneration, credentialRevisions, sessionClearRevisions, legacyMigrationBlocked, legacySessionHandled, forgotten, storageReset, storageResetAcknowledged });
  const writer = createStateWriter(host.store, hasCas, archive, persistence => {
    const previous = store.get().persistence;
    if (previous.state !== persistence.state || previous.message !== persistence.message) patch({ persistence: { ...previous, ...persistence, message: persistence.message } });
  }, acceptExternal);
  const scopedPersist = (generation: number, requireCurrent = () => {}, guard?: StateGuard) => {
    const plain = createPersist(host.store, hasCas, async () => {
      requireCurrent();
      await writer.requireGeneration(generation, guard);
      requireCurrent();
    }, true);
    async function get<T>(name: string): Promise<T | null> {
      if (!await hasCas()) return plain.get(name);
      const head = writer.archiveAt(await writer.load());
      if (head.auxiliary && Object.hasOwnProperty.call(head.auxiliary, name)) return head.auxiliary[name] as T | null;
      if (head.legacyMigrationBlocked) return null;
      return (await host.store.getVersioned!(name)).value as T | null;
    }
    async function change(name: string, value: unknown, missing = false) {
      if (!await hasCas()) {
        if (missing) return plain.setIfMissing(name, value);
        return value === null ? plain.delete(name) : plain.set(name, value);
      }
      const legacy = missing ? await get(name) : null;
      requireCurrent();
      const committed = await writer.transaction(() => ({ ...archive(), auxiliary: {
        ...auxiliary, [name]: missing ? auxiliary?.[name] ?? legacy ?? value : value,
      } }), () => {
        requireCurrent();
        return generation === storageGeneration && (!guard || guard());
      }, result => { auxiliary = result.auxiliary; });
      if (!committed) throw staleWrite;
    }
    return { get, set: (name: string, value: unknown) => change(name, value), delete: (name: string) => change(name, null),
      setIfMissing: (name: string, value: unknown) => change(name, value, true) };
  };
  const networkPersist: Persist = {
    ...persist,
    async get<T>(name: string): Promise<T | null> {
      if (legacyRecords.has(name)) return legacyRecords.get(name) as T;
      if (name === 'credentials' && authRecords) return authRecords.credentials as T;
      if (authRecords) return name === 'session' ? authRecords.session as T : null;
      if ((legacyMigrationBlocked || pendingReset || resetting) && (name === 'credentials' || legacySessionKeys.has(name))) return null;
      if (legacySessionHandled && legacySessionKeys.has(name)) return null;
      return persist.get<T>(name);
    },
  };
  const network = dependencies.createNetwork?.(host, networkPersist, {
    now: clock.now, simulatorBase: options.simulatorBase, commit: commitNetwork, credentialRevision, sessionFence,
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
    const weeks = Math.max(school?.weeks ?? 0, lastClassWeek(record.schoolSlots));
    return { termId: record.term || school?.termId || '', termName: school?.termName || record.term,
      termStart: termStart || school?.termStart || null, weeks, source: termStart ? 'user' : school?.source ?? 'default' };
  };
  const lastClassWeek = (slots: TimetableSlot[]) => slots.reduce((max, slot) => Math.max(max, ...slot.weeks), 0);
  function scheduleState(record: SavedState): Partial<AppState> {
    const dates = calendar(record);
    const items = record.adjustments.term === record.term ? record.adjustments.items : [];
    const adjusted = applyAdjustments(record.schoolSlots, record.prefs.applyAdjustments ? items : []);
    baseSlots = adjusted.slots;
    cancelled = adjusted.cancelled;
    upcoming = undefined;
    const slots = applyOverlay(baseSlots, termOverlay(record.overlay, record.term)).slots;
    if (dates) dates.weeks = Math.max(dates.weeks, lastClassWeek(slots));
    return { calendar: dates, periods: mergePeriods(record.periods, slots), adjustments: datedAdjustments(items, dates), slots };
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
  function restoreView(changes: Partial<AppState> = {}) {
    const record = source();
    patch({ ...scheduleState(record), ...gradesState(record), demo: !!demo, account: record.account, prefs: record.prefs,
      exams: refreshedExams(record), officialGpa: record.officialGpa, completion: renderCompletion(record.completion, record.plan, record.schoolGrades, record.schoolSlots),
      notices: record.notices, subscriptions: record.subscriptions, sync: record.sync,
      legacyLoginNeedsConfirmation: !record.account && record.migration?.requiresLogin || undefined, storageReset, ...changes });
  }

  async function acceptExternal(next: StateArchive) {
    if (!jwxtGuard()(next)) roomScope = undefined;
    const generationChanged = (next.storageGeneration ?? 0) !== storageGeneration;
    const identityChanged = generationChanged || next.active.account?.username !== saved.account?.username ||
      next.active.prefs.route !== saved.prefs.route;
    const sessionChanged = JSON.stringify(next.auth?.session) !== JSON.stringify(authRecords?.session);
    const credentialsChanged = JSON.stringify(next.auth?.credentials) !== JSON.stringify(authRecords?.credentials);
    const resetChanged = !sameReset(storageReset, next.storageReset);
    if (generationChanged) {
      cancelLogin('direct');
      cancelLogin('webvpn');
      network?.fence?.();
      roomScope = undefined;
      legacyRecords.clear();
    }
    if (identityChanged) invalidate();
    storageGeneration = next.storageGeneration ?? 0;
    sessionClearRevisions = next.sessionClearRevisions;
    if (next.active.term !== saved.term) externalTermRevision++;
    saved = next.active;
    profiles = new Map(next.inactive);
    authRecords = next.auth;
    if (next.auxiliary?.[ROOM_META_KEY] !== auxiliary?.[ROOM_META_KEY]) roomScope = undefined;
    auxiliary = next.auxiliary;
    credentialRevisions = next.credentialRevisions;
    legacyMigrationBlocked = next.legacyMigrationBlocked ?? false;
    migrationOwner = next.migrationOwner;
    legacySessionHandled = next.legacySessionHandled ?? false;
    forgotten = next.forgotten ?? [];
    storageReset = next.storageReset;
    storageResetAcknowledged = next.storageResetAcknowledged ?? false;
    noticeScope = undefined;
    if (identityChanged || sessionChanged || credentialsChanged) {
      await network?.restore(saved.prefs.route, saved.account?.username ?? null, identityChanged);
    }
    if (!demo) restoreView(networkState());
    else if (resetChanged) patch({ storageReset });
    if (!readOnly && store.get().ready) void writer.afterWrites().then(() => automaticPublish(true));
  }

  function commit(record: SavedState, changed: Partial<AppState>, deferWrite = false, guard?: StateGuard): Promise<void> {
    if (demo) demo.state = record;
    else saved = record;
    patch(changed);
    if (demo || readOnly) return Promise.resolve();
    if (deferWrite) {
      writer.stage(guard);
      return Promise.resolve();
    }
    return writer.save(guard);
  }
  const allSessions = () => upcoming ??= termSessions(store.get().slots, store.get().calendar, store.get().periods);
  let publisher: Promise<ReturnType<typeof import('./widget/publish.ts').createPublisher>> | undefined;
  function publish(refreshRealReminders = false, resumed = false) {
    publisher ??= import('./widget/publish.ts').then(({ createPublisher }) => createPublisher(host, {
      writer, info, now: clock.now, calendar, demo: () => demo?.state, exams: refreshedExams, style: options.widgetStyle,
      coverage(coveredThrough) {
        if (store.get().classReminderCoveredThrough !== coveredThrough) patch({ classReminderCoveredThrough: coveredThrough });
      },
    }));
    return publisher.then(run => run(refreshRealReminders, resumed));
  }
  const automaticPublish = (refreshRealReminders = false) => { void publish(refreshRealReminders).catch(() => {}); };
  function publishAfter(writing: Promise<void>) {
    const generation = epoch;
    return writing.then(() => { if (epoch === generation) automaticPublish(); });
  }
  const staleSyncWrite = (error: unknown) => { if (error !== staleWrite) throw error; };

  function invalidate() {
    epoch++;
    if (store.get().classReminderCoveredThrough !== undefined) patch({ classReminderCoveredThrough: undefined });
    running.clear();
    checking = undefined;
    roomScope = undefined;
    termRequests.clear();
    lookingUpTerm = undefined;
    selectedTerm = undefined;
    syncing = undefined;
    saved = { ...saved, sync: restoreStatuses(saved.sync, now()) };
  }
  async function setSetting<K extends keyof Prefs>(key: K, value: Prefs[K]): Promise<void> {
    await init();
    if (key === 'classReminderMinutes' && value !== null && (!Number.isInteger(value) || Number(value) < 0)) throw new Error('请填写有效的提醒分钟数');
    if (key === 'cohort' && value !== null && (!Number.isInteger(value) || Number(value) < 1900 || Number(value) > 2099)) throw new Error('请填写四位入学年份');
    if (key === 'route' && !demo && network?.records && value !== saved.prefs.route) {
      await network.setRoute(value as Route);
      return;
    }
    const record = copySource();
    record.prefs = { ...record.prefs, [key]: value };
    record.edited = [...new Set([...record.edited ?? [], key])];
    if (key === 'cohort') {
      record.explicitCohort = value !== null;
      if (!record.explicitCohort) record.prefs.cohort = inferredCohort(record.account?.studentId ?? record.account?.username);
    }
    const scheduleChanged = key === 'applyAdjustments';
    const writing = commit(record, { prefs: record.prefs, ...(scheduleChanged ? scheduleState(record) : {}) });
    if (scheduleChanged || key === 'classReminderMinutes' || key === 'lockscreenNextClass' || key === 'theme') await publishAfter(writing);
    else await writing;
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
      const batch = await newBatch();
      if (session.epoch !== epoch) throw new SessionExpiredError('jwxt', '账号或连接方式已切换');
      const [completion, plan] = await Promise.all([startModule('completion', batch), startModule('plan', batch)]);
      const failed = [completion.status !== 'ok' ? '学业进度' : '', plan.status !== 'ok' ? '培养方案' : ''].filter(Boolean);
      return failed.length ? failed.join('、') + '刷新失败，请从教务重新同步。' : undefined;
    },
  };
  type RoomsAssembly = ReturnType<NonNullable<CoreDependencies['createRoomsModule']>>;
  let roomScope: Promise<RoomsAssembly> | undefined;
  function roomsModule(): Promise<RoomsAssembly> {
    if (roomScope) return roomScope;
    const generation = storageGeneration, revision = epoch;
    const requireCurrent = () => {
      if (generation !== storageGeneration || revision !== epoch) throw new SessionExpiredError('jwxt', '本地存储已重置，教室结果已过期');
    };
    const scoped = { ...ctx, persist: readOnly ? persist : scopedPersist(generation, requireCurrent, jwxtGuard()) };
    return roomScope = dependencies.createRoomsModule ? Promise.resolve(dependencies.createRoomsModule(scoped))
      : import('./rooms/index.ts').then(module => module.createRoomsModule(scoped));
  }
  const modules = {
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
  async function newBatch(requestedTerm?: string, readOnly = false) {
    if (requestedTerm && !/^\d{4}-\d{4}-[123]$/.test(requestedTerm)) throw new ParseError('calendar', '学期格式应为 YYYY-YYYY-N，如 2025-2026-2。');
    const revision = epoch, generation = storageGeneration, guard = jwxtGuard();
    const { createJwxtBatch } = await import('./jwxt/index.ts');
    const requireCurrent = () => {
      if (revision !== epoch) throw new SessionExpiredError('jwxt', '账号或连接方式已切换');
    };
    const scoped: SchoolClient = {
      get route() { return client.route; },
      async emap<T>(...args: Parameters<SchoolClient['emap']>) { requireCurrent(); return client.emap<T>(...args); },
      request(...args) { requireCurrent(); return client.request(...args); },
      rewrite: url => client.rewrite(url),
      stats: () => client.stats(),
    };
    const cache: Persist = readOnly ? { get: persist.get, set: async () => {}, delete: async () => {} } : scopedPersist(generation, requireCurrent, guard);
    return Object.assign(createJwxtBatch(scoped, cache, clock, { term: requestedTerm ?? saved.term, requestedTerm, grades: saved.schoolGrades,
      studentId: saved.account?.studentId, shareTerm: fetch => {
        requireCurrent();
        if (lookingUpTerm) return lookingUpTerm;
        const request = fetch().finally(() => { if (lookingUpTerm === request) lookingUpTerm = undefined; });
        lookingUpTerm = request;
        return request;
      } }), { guard });
  }

  function setTerm(record: SavedState, term: string) {
    const { '': unassigned, ...dates } = record.termStarts;
    if (unassigned !== undefined) record.termStarts = { [term]: unassigned, ...dates };
    if (record.edited?.includes('overlay:')) record.edited = record.edited.map(key => key === 'overlay:' ? 'overlay:' + term : key);
    record.term = term;
  }

  function saveTermHistory(record: SavedState, term: string, updates: ArchivedTerm, syncedAt: TermSyncTimes) {
    const previous = record.history?.[term];
    record.history = { ...record.history, [term]: { ...previous, ...updates, syncedAt: { ...previous?.syncedAt, ...syncedAt } } };
  }

  function applyTermData(record: SavedState, updates: ArchivedTerm) {
    const { term } = record;
    if (updates.schedule) {
      record.schoolSlots = updates.schedule.slots;
      if (term && termOverlay(record.overlay, '').length) record.overlay = readOverlay(JSON.stringify(record.overlay), term);
    }
    if (updates.calendar?.termId === term) record.schoolCalendar = updates.calendar;
    if (updates.adjustments?.term === term) record.adjustments = updates.adjustments;
    if (updates.exams) record.exams = updates.exams;
  }

  function termState(record: SavedState) {
    return { ...scheduleState(record), sync: record.sync, exams: refreshedExams(record),
      completion: renderCompletion(record.completion, record.plan, record.schoolGrades, record.schoolSlots) };
  }

  function applyResult<K extends Exclude<JwxtModule, TermModule>>(record: SavedState, module: K, value: JwxtResult[K]): Partial<AppState> {
    switch (module) {
      case 'grades': record.schoolGrades = value as JwxtResult['grades']; return gradesState(record);
      case 'periods': record.periods = value as JwxtResult['periods']; return scheduleState(record);
      case 'officialGpa': record.officialGpa = value as JwxtResult['officialGpa']; return { officialGpa: record.officialGpa };
      case 'plan': record.plan = value as JwxtResult['plan']; return gradesState(record);
      case 'completion': record.completion = value as JwxtResult['completion']; return {};
      default: return {};
    }
  }
  const customNotices = dependencies.createNoticesModule?.(ctx);
  let noticeScope: { epoch: number; module: Promise<NoticesAssembly> } | undefined;
  const savedNotices = (): NoticeCache => ({ details: {}, pins_verified: {}, oaChannelById: {}, nextSubscription: 1,
    ...saved.noticeMeta, items: saved.notices, subscriptions: saved.subscriptions });
  function noticesModule(): Promise<NoticesAssembly> {
    if (customNotices) return Promise.resolve(customNotices);
    if (noticeScope?.epoch === epoch) return noticeScope.module;
    const generation = epoch;
    const assertCurrent = () => {
      if (generation !== epoch) throw new SessionExpiredError('oa', '账号或模式已切换，通知结果已过期');
    };
    const module = Promise.all([import('./notices/index.ts'), import('./state-replay.ts'), import('./notices/subscriptions.ts')])
      .then(([{ claimNoticeMatches, createNoticesModule, noticeOrder }, { canonicalNoticeRules, replayNoticeCache }, { subscriptionKey }]) => {
      function noticeRecord({ items, subscriptions, ...noticeMeta }: NoticeCache) {
        const alreadyRead = new Set(saved.notices.filter(item => item.read).map(item => item.id));
        const notices = items.map(item => alreadyRead.has(item.id) && !item.read ? { ...item, read: true } : item).sort(noticeOrder);
        return { ...saved, noticeMeta, notices, subscriptions };
      }
      return createNoticesModule({ ...ctx, requireCurrent: assertCurrent, subscriptionId: stateWriterId,
        async readCache() {
          assertCurrent();
          return canonicalNoticeRules(savedNotices());
        },
        async writeCache(snapshot, refresh, previous) {
          assertCurrent();
          const record = noticeRecord(replayNoticeCache(previous, snapshot, savedNotices()));
          await commit(record, noticeSnapshot(record), refresh && noticeSyncGeneration === epoch);
        },
        async saveSubscription(rule) {
          const key = subscriptionKey(rule);
          let selected = rule;
          const committed = await writer.transaction(() => {
            const latest = canonicalNoticeRules(savedNotices());
            selected = latest.subscriptions.find(item => subscriptionKey(item) === key) ?? rule;
            if (selected === rule) latest.subscriptions = [...latest.subscriptions, rule];
            return { ...archive(), active: noticeRecord(latest) };
          }, () => generation === epoch, result => {
            saved = result.active;
            patch(noticeSnapshot(saved));
          });
          if (!committed) throw staleWrite;
          return selected;
        },
        async claimMatches(snapshot, previous, candidates) {
          let hits: typeof candidates = [];
          const committed = await writer.transaction(() => {
            const latest = savedNotices();
            const merged = replayNoticeCache(previous, snapshot, latest);
            const claim = claimNoticeMatches({ ...merged, matches: latest.matches, claimed: latest.claimed }, candidates);
            hits = claim.hits;
            return { ...archive(), active: noticeRecord(claim.cache) };
          }, () => generation === epoch, result => {
            saved = result.active;
            patch(noticeSnapshot(saved));
          });
          assertCurrent();
          return committed ? hits : [];
        },
      });
    });
    noticeScope = { epoch, module };
    return module;
  }
  function noticeSnapshot(record: SavedState): Pick<AppState, 'notices' | 'subscriptions'> {
    return customNotices?.snapshot?.() ?? { notices: record.notices, subscriptions: record.subscriptions };
  }
  const running = new Map<ModuleId, Promise<ModuleStatus>>();
  let syncing: Promise<AppState['sync']> | undefined;
  let noticeSyncGeneration: number | undefined;
  function expiredSession(session: AppState['session'], error: unknown, at: string) {
    if (error instanceof NetworkError && error.kind === 'need-vpn') return { ...session, vpn: 'expired' as const, checkedAt: at };
    return error instanceof SessionExpiredError && (error.site === 'jwxt' || error.site === 'vpn')
      ? { ...session, [error.site]: 'expired' as const, checkedAt: at } : session;
  }

  type TermResult<K extends TermModule> = { value: JwxtResult[K] } | { error: unknown };
  const termRequests = new Map<string, Promise<TermResult<TermModule>>>();
  let termSequence = 0;
  let externalTermRevision = 0;
  let lookingUpTerm: Promise<TermSelection> | undefined;
  let selectedTerm: { term: string; order: number } | undefined;
  const staleStatus = (): ModuleStatus => ({ status: 'stale', at: now() });
  const staleSync = (requested: readonly ModuleId[]) => ({
    ...saved.sync, ...fromEntries(requested.map(key => [key, staleStatus()])),
  }) as AppState['sync'];

  type SyncBatch = Awaited<ReturnType<typeof newBatch>>;
  function startTermModules(requested: readonly TermModule[], batch: SyncBatch) {
    const revision = epoch, termRevision = externalTermRevision, order = ++termSequence;
    const sync = { ...saved.sync };
    for (const key of requested) sync[key] = { status: 'running', at: sync[key].at };
    saved = { ...saved, sync };
    const result = Promise.resolve().then(async () => {
      const term = await batch.term(requested[0]!).then(value => value, (error: unknown) => ({ error }));
      if (revision !== epoch) return staleSync(requested);
      if ('value' in term && (termRevision === externalTermRevision || term.value === saved.term) &&
          (!selectedTerm || selectedTerm.order < order)) selectedTerm = { term: term.value, order };
      function load<K extends TermModule>(key: K): Promise<TermResult<K> | undefined> {
        if (!requested.includes(key)) return Promise.resolve(undefined);
        if ('error' in term) return Promise.resolve({ error: term.error });
        const id = JSON.stringify([term.value, key]);
        const waiting = termRequests.get(id);
        if (waiting) return waiting as Promise<TermResult<K>>;
        const task = batch.fetch[key]().then(value => ({ value }), (error: unknown) => ({ error }))
          .finally(() => { if (termRequests.get(id) === task) termRequests.delete(id); });
        termRequests.set(id, task);
        return task;
      }
      const [slots, dates, adjustments, exams] = await Promise.all([
        load('schedule'), load('calendar'), load('adjustments'), load('exams'),
      ]);
      const at = now();
      const responses = [['schedule', slots], ['calendar', dates], ['adjustments', adjustments], ['exams', exams]] as const;
      const responseTerm = (value: JwxtResult[TermModule]) => 'termId' in value ? value.termId
        : 'term' in value ? value.term : 'value' in term ? term.value : '';
      const archiveUpdates = (target: string) => {
        const updates: ArchivedTerm = {}, syncedAt: TermSyncTimes = {};
        for (const [key, response] of responses) {
          if (!response || 'error' in response || responseTerm(response.value) !== target) continue;
          Object.assign(updates, { [key]: response.value });
          if ('value' in term && !term.unconfirmed) syncedAt[key] = at;
        }
        return { updates, syncedAt };
      };
      if (revision === epoch && termRevision !== externalTermRevision && (!('value' in term) || term.value !== saved.term)) {
        if ('value' in term) {
          const { updates, syncedAt } = archiveUpdates(term.value);
          if (Object.keys(updates).length) {
            const record = { ...saved };
            saveTermHistory(record, term.value, updates, syncedAt);
            await commit(record, {}, !!syncing, batch.guard).catch(staleSyncWrite);
          }
        }
        return staleSync(requested);
      }
      if (revision !== epoch || !batch.guard() || 'value' in term && selectedTerm?.term !== term.value && (selectedTerm?.order ?? 0) > order) {
        return staleSync(requested);
      }
      const record = { ...saved, sync: { ...saved.sync } };
      const receivedTerm = 'value' in term && [slots, dates, adjustments, exams].some(response => response && 'value' in response)
        ? term.value : '';
      const currentTerm = slots && 'error' in slots && record.term ? record.term : receivedTerm || record.term;
      if (receivedTerm && currentTerm !== receivedTerm) {
        const { updates, syncedAt } = archiveUpdates(receivedTerm);
        saveTermHistory(record, receivedTerm, updates, syncedAt);
      }
      if (record.term !== currentTerm) {
        const archived = record.history?.[currentTerm];
        if (record.term) saveTermHistory(record, record.term, {
          ...((record.termSyncedAt?.schedule || record.schoolSlots.length) && { schedule: { term: record.term, slots: record.schoolSlots } }),
          ...(record.schoolCalendar && { calendar: record.schoolCalendar }),
          ...(record.adjustments.term === record.term && { adjustments: record.adjustments }),
          ...((record.termSyncedAt?.exams || record.exams.length) && { exams: record.exams }),
        }, record.termSyncedAt ?? {});
        setTerm(record, currentTerm);
        record.schoolSlots = archived?.schedule?.slots ?? [];
        record.schoolCalendar = archived?.calendar ?? null;
        record.adjustments = archived?.adjustments ?? { term: '', items: [] };
        record.exams = archived?.exams ?? [];
        record.termSyncedAt = archived?.syncedAt ?? {};
        for (const key of termModules) {
          const syncedAt = record.termSyncedAt[key];
          record.sync[key] = { status: syncedAt ? 'ok' : 'stale', at: syncedAt ?? null };
        }
      }
      record.termSyncedAt = { ...record.termSyncedAt };
      let session = store.get().session;
      for (const [key, response] of responses) {
        if (!response) continue;
        if ('error' in response) {
          record.sync[key] = { status: 'error', at, error: errorFor(response.error) };
          session = expiredSession(session, response.error, at);
        } else {
          const actual = responseTerm(response.value);
          const unconfirmed = 'unconfirmed' in term && term.unconfirmed;
          const confirmed = actual === currentTerm && !unconfirmed;
          if (confirmed) record.termSyncedAt[key] = at;
          record.sync[key] = { status: confirmed ? 'ok' : 'stale', at,
            ...(unconfirmed && { error: { code: 'school-down', message: '当前学期未确认，已按上次学期刷新' } }) };
        }
      }
      applyTermData(record, {
        ...(slots && 'value' in slots && { schedule: slots.value }),
        ...(dates && 'value' in dates && { calendar: dates.value }),
        ...(adjustments && 'value' in adjustments && { adjustments: adjustments.value }),
        ...(exams && 'value' in exams && receivedTerm === currentTerm && { exams: exams.value }),
      });
      const changes = { ...termState(record), session };
      const writing = commit(record, changes, !!syncing, batch.guard);
      await (syncing ? writing : publishAfter(writing)).catch(staleSyncWrite);
      return revision === epoch && batch.guard() && currentTerm === saved.term ? record.sync : staleSync(requested);
    });
    patch({ sync });
    return result;
  }

  function startModule(module: Exclude<ModuleId, TermModule>, batch: SyncBatch): Promise<ModuleStatus> {
    const pending = running.get(module);
    if (pending) return pending;
    if (demo) return Promise.resolve(demo.state.sync[module]);
    const revision = epoch;
    saved = { ...saved, sync: { ...saved.sync, [module]: { status: 'running', at: saved.sync[module].at } } };
    patch({ sync: saved.sync });
    const operation = (async (): Promise<ModuleStatus> => {
      let changes: Partial<AppState> = {}, status: ModuleStatus;
      let record: SavedState | undefined;
      try {
        if (module === 'notices') {
          noticeSyncGeneration = syncing ? revision : undefined;
          try { await (await noticesModule()).refresh(); }
          finally { if (noticeSyncGeneration === revision) noticeSyncGeneration = undefined; }
          if (revision !== epoch) return { status: 'stale', at: now() };
          changes = noticeSnapshot(saved);
        } else {
          const result = await batch.fetch[module]();
          if (revision !== epoch || !batch.guard()) return staleStatus();
          record = { ...saved };
          changes = applyResult(record, module, result);
          if (module === 'grades' || module === 'plan' || module === 'completion') {
            changes.completion = renderCompletion(record.completion, record.plan, record.schoolGrades, record.schoolSlots);
          }
          const { studentId, name } = batch.student();
          const account = record.account;
          if (account && (studentId && account.studentId !== studentId || name && account.name !== name)) {
            record.account = { ...account, studentId: studentId ?? account.studentId, name: name ?? account.name };
            if (!record.explicitCohort) record.prefs = { ...record.prefs, cohort: inferredCohort(record.account.studentId ?? account.username) };
            changes = { ...changes, account: record.account, prefs: record.prefs };
          }
        }
        status = { status: 'ok', at: now() };
      } catch (error) {
        if (revision !== epoch || error === staleWrite) return staleStatus();
        const at = now();
        status = { status: 'error', at, error: errorFor(error) };
        changes.session = expiredSession(store.get().session, error, at);
        if (module === 'notices') Object.assign(changes, noticeSnapshot(saved));
      }
      const next = { ...record ?? saved, sync: { ...saved.sync, [module]: status } };
      const writing = commit(next, { ...changes, sync: next.sync }, !!syncing, module === 'notices' ? undefined : batch.guard);
      await (!syncing && changes.slots ? publishAfter(writing) : writing).catch(staleSyncWrite);
      return revision === epoch && (module === 'notices' || batch.guard()) ? status : staleStatus();
    })().finally(() => { if (running.get(module) === operation) running.delete(module); });
    running.set(module, operation);
    return operation;
  }
  async function archiveTerm(term: string, requested: readonly TermModule[], batch: SyncBatch) {
    const generation = epoch, statuses: Partial<AppState['sync']> = {};
    const updates: ArchivedTerm = {}, syncedAt: TermSyncTimes = {};
    await Promise.all(requested.map(async key => {
      try {
        const result = await batch.fetch[key]();
        Object.assign(updates, { [key]: result });
        const at = now();
        syncedAt[key] = at;
        statuses[key] = { status: 'ok', at };
      } catch (error) {
        statuses[key] = { status: 'error', at: now(), error: errorFor(error) };
      }
    }));
    if (generation !== epoch || !batch.guard()) return staleSync(requested);
    if (Object.keys(updates).length) {
      const record = { ...saved };
      if (term === record.term) {
        applyTermData(record, updates);
        record.termSyncedAt = { ...record.termSyncedAt, ...syncedAt };
        record.sync = { ...record.sync, ...statuses };
        await publishAfter(commit(record, termState(record), false, batch.guard)).catch(staleSyncWrite);
      } else {
        saveTermHistory(record, term, updates, syncedAt);
        await commit(record, {}, false, batch.guard).catch(staleSyncWrite);
      }
    }
    return generation === epoch && batch.guard() ? { ...saved.sync, ...statuses } : staleSync(requested);
  }

  const sync: SuperJLU['sync'] = {
    async all(opts) {
      await init();
      if (demo) return demo.state.sync;
      const revision = epoch;
      if (opts?.term) {
        const batch = await newBatch(opts.term);
        if (revision !== epoch) return staleSync(moduleIds);
        const [archived, shared] = await Promise.all([
          archiveTerm(opts.term, termModules, batch),
          Promise.all(moduleIds.filter(key => !isTermModule(key)).map(async key => [key, await startModule(key, batch)] as const)),
        ]);
        return { ...archived, ...fromEntries(shared) };
      }
      if (syncing) return syncing;
      const before = client.stats(), created = newBatch();
      const work = Promise.resolve().then(async () => {
        const batch = await created;
        if (revision !== epoch) return staleSync(moduleIds);
        await Promise.all([startTermModules(termModules, batch),
          ...moduleIds.filter(module => !isTermModule(module)).map(module => startModule(module, batch))]);
        if (revision === epoch) {
          capture(before, batch);
          await publishAfter(writer.flush()).catch(staleSyncWrite);
        }
        return revision === epoch && batch.guard() ? store.get().sync : staleSync(moduleIds);
      }).finally(() => { if (syncing === work) syncing = undefined; });
      syncing = work;
      return work;
    },
    async module(module, opts) {
      await init();
      if (demo) return demo.state.sync[module];
      const revision = epoch;
      if (isTermModule(module) && opts?.term) {
        const requested = module === 'schedule' && saved.prefs.applyAdjustments ? ['schedule', 'adjustments'] as const : [module];
        const batch = await newBatch(opts.term);
        return revision === epoch ? (await archiveTerm(opts.term, requested, batch))[module] : staleStatus();
      }
      if (isTermModule(module)) {
        if (syncing) return (await syncing)[module];
        const before = client.stats(), batch = await newBatch();
        if (revision !== epoch) return staleStatus();
        if (syncing) return (await syncing)[module];
        const results = await startTermModules([module], batch);
        if (revision === epoch && !syncing) capture(before, batch);
        return results[module];
      }
      const pending = running.get(module);
      if (pending) return pending;
      const before = client.stats(), batch = await newBatch();
      if (revision !== epoch) return staleStatus();
      const result = await startModule(module, batch);
      if (revision === epoch && !syncing) capture(before, batch);
      return result;
    },
  };

  async function noticeAction<T>(fn: () => Promise<T>): Promise<T> {
    await init();
    const revision = epoch;
    try {
      const result = await fn();
      if (revision !== epoch) throw new SessionExpiredError('oa', '账号或模式已切换，通知结果已过期');
      return result;
    } finally {
      if (revision === epoch && !demo && customNotices) patch(noticeSnapshot(saved));
    }
  }
  function selectAccount(username: string | null, route = saved.prefs.route) {
    const previous = saved.account?.username ?? null;
    const nextProfiles = new Map(profiles);
    let record = saved;
    if (previous !== username) {
      const next = nextProfiles.get(username);
      nextProfiles.delete(username);
      nextProfiles.set(previous, saved);
      const prefs = { ...saved.prefs, cohort: next?.prefs.cohort ?? null,
        defaultScheme: next?.prefs.defaultScheme ?? 'comprehensive', gpaRule: next?.prefs.gpaRule ?? saved.prefs.gpaRule };
      record = next ? { ...next, prefs } : blankSaved(prefs);
    }
    const account = username === null ? null : record.account ?? { username, studentId: accountId(username) };
    const prefs = { ...record.prefs, route,
      cohort: record.explicitCohort ? record.prefs.cohort : inferredCohort(account?.studentId ?? account?.username) };
    return { record: { ...record, account, prefs, sync: restoreStatuses(record.sync, now()) }, profiles: nextProfiles };
  }
  function networkState() {
    return { session: demo ? initialSession() : network?.session() ?? initialSession(), savedAccounts: network?.savedAccounts() ?? [] };
  }

  async function commitNetwork(change: NetworkChange, valid: () => boolean, activate: () => void): Promise<boolean> {
    if (readOnly) {
      if (!valid()) return false;
      activate();
      patch(networkState());
      return true;
    }
    const generation = epoch, diskGeneration = storageGeneration;
    const priorCredentials = authRecords?.credentials;
    const priorSession = authRecords?.session;
    if (host.legacy && change.forgotten) await host.prefs.set(legacyForgottenKey(change.forgotten), true);
    const forgottenRevision = change.forgotten && stateWriterId();
    const owner = change.session?.owner;
    const credentialsCurrent = () => change.action !== 'login' || !owner || credentialRevision(owner) === change.credentialRevision;
    const clear = change.action === 'session' ? change.site : undefined;
    const clearRevision = clear || change.action === 'logout' ? stateWriterId() : undefined;
    const canRebase = () => (!!replay || !!clear) && priorSession !== authRecords?.session &&
      priorSession?.owner === authRecords?.session.owner && priorSession?.route === authRecords?.session.route;
    const replay = change.action === 'refresh' && change.session
      ? (await import('./state-replay.ts')).replaySession : undefined;
    const records = () => ({
      session: clear ? clearSessionSite(authRecords?.session ?? change.session!, clear) :
        replay ? replay(priorSession, change.session!, authRecords?.session)
        : change.session ?? authRecords?.session ?? emptySession(saved.prefs.route),
      credentials: change.credentials === undefined ? authRecords?.credentials ?? null :
        replayCredentials(priorCredentials, change.credentials, authRecords?.credentials, change.forgotten),
    });
    const next = () => {
      const selected = change.action === 'login' || change.action === 'logout'
        ? selectAccount(change.session!.owner, change.session!.route) : { record: saved, profiles };
      const active = change.action === 'route' ? { ...selected.record, prefs: { ...selected.record.prefs, route: change.session!.route },
        sync: restoreStatuses(selected.record.sync, now()), edited: [...new Set([...selected.record.edited ?? [], 'route'])] } : selected.record;
      return { ...archive(), active, inactive: [...selected.profiles], auth: records(),
        sessionClearRevisions: clear ? { ...sessionClearRevisions, [clear]: clearRevision } :
          clearRevision ? fromEntries(sessionSiteIds.map(site => [site, clearRevision])) : sessionClearRevisions,
        credentialRevisions: forgottenRevision ? { ...credentialRevisions, [change.forgotten!]: forgottenRevision } : credentialRevisions,
        legacySessionHandled: legacySessionHandled || change.action === 'logout' || change.action === 'login',
        forgotten: change.forgotten ? [...new Set([...forgotten, change.forgotten])] : forgotten };
    };
    // A retry can install a newer session for the same account. Its changed fields
    // are merged above. An account or route change still ends the operation.
    return writer.transaction(next, (rebased = false) => diskGeneration === storageGeneration && credentialsCurrent() &&
      (change.fence === undefined || change.fence === sessionFence(change.site)) &&
      (valid() || rebased && canRebase()) &&
      (change.action === 'login' || change.action === 'logout' || change.action === 'forget' || generation === epoch), result => {
      activate();
      authRecords = result.auth;
      credentialRevisions = result.credentialRevisions;
      sessionClearRevisions = result.sessionClearRevisions;
      if (clear) roomScope = undefined;
      if (authRecords) {
        network?.installCredentials?.(authRecords.credentials);
        if ((replay || clear) && JSON.stringify(change.session) !== JSON.stringify(authRecords.session)) network?.installSession?.(authRecords.session);
      }
      legacySessionHandled = result.legacySessionHandled ?? false;
      forgotten = result.forgotten ?? [];
      if (change.action === 'login' || change.action === 'logout' || change.action === 'route' || change.action === 'session') {
        invalidate();
        saved = result.active;
        profiles = new Map(result.inactive);
        restoreView({ ...networkState(), ...(change.action === 'logout' ? { login: idleStep, vpnLogin: idleStep } : {}) });
        if (!demo || change.action === 'logout') automaticPublish(change.action === 'logout');
      } else if (change.action === 'forget') patch({ savedAccounts: network?.savedAccounts() ?? [] });
    });
  }

  function cancelLogin(route: Route) {
    loginGeneration[route]++;
    delete loginTarget[route];
    if (route === 'direct') {
      network?.auth.cancel();
      patch({ login: idleStep });
    } else {
      network?.vpn.cancel();
      patch({ vpnLogin: idleStep });
    }
  }

  async function applyLogin(route: Route, action: () => Promise<LoginStep>): Promise<LoginStep> {
    const attempt = loginGeneration[route];
    const current = () => attempt === loginGeneration[route];
    await init();
    if (!current()) return idleStep;
    if (demo) await app.demo.exit();
    if (!current()) return idleStep;
    const revision = epoch;
    const step = await action();
    if (!network?.records && step.step === 'success') {
      const committed = await writer.transaction(() => {
        const selected = selectAccount(step.username, route);
        return { ...archive(), active: selected.record, inactive: [...selected.profiles] };
      }, () => epoch === revision && current(), result => {
          invalidate();
          saved = result.active;
          profiles = new Map(result.inactive);
          restoreView(networkState());
          automaticPublish();
        });
      if (!committed) return idleStep;
    }
    if (step.step !== 'idle' && current() && (!network?.records || revision === epoch)) {
      patch({ ...networkState(), ...(route === 'direct' ? { login: step } : { vpnLogin: step }) });
    }
    return step;
  }
  const authUnavailable = async (): Promise<LoginStep> => ({ step: 'error', error: { code: 'internal', message: '登录模块尚未装配' } });
  const loginFor = (route: Route) => {
    const flow = route === 'direct' ? network?.auth : network?.vpn;
    return {
      start(username: string, password: string, remember: boolean) {
        loginGeneration[route]++;
        loginGeneration[route === 'direct' ? 'webvpn' : 'direct']++;
        loginTarget[route] = normalizeUsername(username);
        return applyLogin(route, () => flow ? flow.start(username, password, remember) : authUnavailable());
      },
      captcha: (terminal?: boolean) => live(flow?.captcha && (() => flow.captcha!(terminal))),
      sendCode: (captcha?: string) => applyLogin(route, () => flow ? flow.sendCode(captcha) : authUnavailable()),
      verify: (code: string) => applyLogin(route, () => flow ? flow.verify(code) : authUnavailable()),
      cancel: () => cancelLogin(route),
    };
  };

  const startupReset = new Error('本地存储已重置，旧版补迁结果已过期');
  function requireStartup() { if (pendingReset) throw startupReset; }
  async function restoreInitial() {
    if (!await hasCas()) await waitForStateWrites();
    const loaded = await writer.load();
    requireStartup();
    const prior = loaded.value;
    const head = writer.archiveAt(loaded);
    storageGeneration = head.storageGeneration ?? 0;
    legacyMigrationBlocked = head.legacyMigrationBlocked ?? false;
    legacySessionHandled = head.legacySessionHandled ?? false;
    sessionClearRevisions = head.sessionClearRevisions;
    auxiliary = head.auxiliary;
    saved = normalizeSaved(head.active, now());
    profiles = new Map();
    for (const [username, record] of head.inactive) {
      if ((record.account?.username ?? null) === username) profiles.set(username, normalizeSaved(record, now()));
    }
    migrationOwner = head.migrationOwner;
    authRecords = head.auth;
    credentialRevisions = head.credentialRevisions;
    forgotten = head.forgotten ?? [];
    storageReset = head.storageReset;
    storageResetAcknowledged = head.storageResetAcknowledged ?? false;
    writer.restore(loaded, archive());
    const unverifiedLegacySession = !legacySessionHandled && authRecords?.session.owner &&
      saved.migration?.imported.some(path => /^session\.(?:enc|json)$/.test(path));
    if (unverifiedLegacySession && authRecords && saved.migration) {
      authRecords = { ...authRecords, session: emptySession(saved.prefs.route) };
      saved = { ...saved, account: null, migration: { ...saved.migration, requiresLogin: true } };
      migrationOwner = null;
      legacySessionHandled = true;
    }
    if (readOnly) {
      await network?.restore(saved.prefs.route, saved.account?.username ?? (legacySessionHandled ? null : undefined));
      authRecords = network?.records?.();
      writer.restore(loaded, archive());
      return;
    }
    const migrationDone = host.legacy && await host.prefs.get(legacyMigrationDone) === true;
    requireStartup();
    if (host.legacy) await Promise.all(forgotten.map(username => host.prefs.set(legacyForgottenKey(username), true)));
    requireStartup();
    if (migrationDone && !prior) {
      legacyMigrationBlocked = legacySessionHandled = true;
      writer.restore(loaded, archive());
    }
    let migrated = false;
    const generation = storageGeneration;
    const startupPersist = scopedPersist(generation, requireStartup);
    if (host.legacy && !legacyMigrationBlocked && !migrationDone) {
      const { migrateLegacy } = await import('./migrate/index.ts');
      requireStartup();
      const active = saved.account?.username ?? null;
      const owner = migrationOwner === undefined ? active : migrationOwner;
      const target = owner === active ? (prior && saved) : profiles.get(owner);
      const migrationPersist: typeof startupPersist = {
        ...startupPersist,
        get: name => name === 'credentials' || legacySessionKeys.has(name) ? networkPersist.get(name) : persist.get(name),
        async set(name, value) {
          requireStartup();
          if (name === 'credentials' || legacySessionKeys.has(name)) legacyRecords.set(name, value);
          else await startupPersist.set(name, value);
        },
      };
      const current = target && owner !== active ? {
        ...target,
        prefs: { ...target.prefs, route: saved.prefs.route, theme: saved.prefs.theme, roomFavorites: saved.prefs.roomFavorites,
          noticeChannels: saved.prefs.noticeChannels, applyAdjustments: saved.prefs.applyAdjustments },
        edited: [...new Set([...target.edited ?? [], ...saved.edited ?? []])],
      } : target;
      let oa: LegacyOaFile | undefined;
      await migrateLegacy(host.legacy, migrationPersist, now(), current, async data => { oa = data; }, async state => {
        requireStartup();
        if (oa) {
          const { createNoticesModule } = await import('./notices/index.ts');
          const imported = createNoticesModule({ ...ctx, readCache: async () => null,
            async writeCache({ items, subscriptions: _, ...noticeMeta }) {
              const notices = new Map(state.notices.map(item => [item.id, item]));
              for (const item of items) notices.set(item.id, { ...item, read: notices.get(item.id)?.read ?? item.read });
              state.notices = [...notices.values()];
              state.noticeMeta = { ...state.noticeMeta, ...noticeMeta };
            },
          });
          await imported.importLegacyOa(oa);
        }
        requireStartup();
        migrated = true;
        migrationOwner = state.account?.username ?? owner;
        if (owner === active) saved = normalizeSaved(state, now());
        else {
          profiles.delete(owner);
          profiles.set(migrationOwner, normalizeSaved(state, now()));
        }
      }, { sessionHandled: legacySessionHandled, async wasForgotten(username) {
        return forgotten.includes(username) || await host.prefs.get(legacyForgottenKey(username)) === true;
      } });
    }

    await network?.restore(saved.prefs.route, saved.account?.username ?? (legacySessionHandled ? null : undefined));
    requireStartup();
    const owner = network?.username();
    if (owner && !saved.account) saved = { ...saved, account: { username: owner, studentId: accountId(owner) } };
    authRecords = network?.records?.();
    const upgrading = authRecords && !(prior?.version === 2 && prior.auth) && (prior || authRecords.session.owner || authRecords.credentials);
    legacyRecords.clear();
    const replaced = migrated || upgrading || unverifiedLegacySession;
    if (replaced) {
      if (!await writer.transaction(archive, () => !pendingReset && generation === storageGeneration, acceptExternal)) return;
    } else {
      writer.restore(loaded, archive());
      await writer.refresh();
    }
    requireStartup();
    const migratedProfile = migrationOwner === undefined || migrationOwner === (saved.account?.username ?? null) ? saved : profiles.get(migrationOwner);
    if (host.legacy && !migrationDone && (legacyMigrationBlocked || migratedProfile?.migration?.complete)) {
      await host.prefs.set(legacyMigrationDone, true);
    }
    if (upgrading) {
      const old = (await host.store.list()).filter(name => name === 'credentials' || legacySessionKeys.has(name));
      await Promise.all(old.map(name => disk.delete(name)));
    }
    legacyRecords.clear();
  }

  function init(): Promise<void> {
    if (store.get().ready) return resetting ?? writer.refresh().then(() => {
      if (getDemo && (demo || getDemo())) {
        demo = getDemo();
        restoreView(networkState());
      }
    });
    if (initial) return initial;
    const starting = (async () => {
      if (!readOnly) subscribeHost();
      try { await restoreInitial(); }
      catch (error) { if (error !== startupReset && error !== staleWrite) throw error; }
      await customNotices?.init?.();
      if (saved.account && !saved.explicitCohort) saved = { ...saved, prefs: { ...saved.prefs, cohort: inferredCohort(saved.account.studentId ?? saved.account.username) } };
      while (pendingReset || pendingStateChange) {
        const notice = pendingReset;
        pendingReset = undefined;
        pendingStateChange = false;
        if (notice) await resetStorage(notice);
        else await writer.refresh(true);
      }
      if (!readOnly && legacyMigrationBlocked && (await writer.load()).value === null) await writer.reset();
      demo = getDemo?.();
      restoreView({ ready: true, ...networkState() });
      if (!readOnly) {
        if (typeof window !== 'undefined') window.addEventListener('focus', () => { void resume().catch(() => {}); });
        automaticPublish();
      }
    })();
    return initial = readOnly ? starting.catch(error => {
      initial = undefined;
      hostInfo = undefined;
      storeCas = undefined;
      throw error;
    }) : starting;
  }

  async function resetStorage(notice: NonNullable<AppState['storageReset']>) {
    await writer.reset(notice);
    if (host.legacy) await host.prefs.set(legacyMigrationDone, true);
    const generation = storageGeneration;
    const needsNotice = () => generation === storageGeneration && legacyMigrationBlocked && !storageReset && !storageResetAcknowledged;
    if (needsNotice()) await writer.transaction(() => ({ ...archive(), storageReset: notice }), needsNotice, acceptExternal);
  }

  async function resume() {
    hostInfo = undefined;
    await writer.refresh();
    patch({ exams: refreshedExams(source()) });
    await publish(false, true);
  }

  const schedule: SuperJLU['schedule'] = {
    weekOf: date => weekOf(date, store.get().calendar?.termStart ?? null),
    currentWeek: () => currentWeek(now().slice(0, 10), store.get().calendar),
    week: n => sessionsForWeek(store.get().slots, cancelled, store.get().calendar, store.get().periods, n),
    day: date => sessionsForDay(store.get().slots, cancelled, store.get().calendar, store.get().periods, date),
    attendance(query) {
      if ('date' in query) return { date: query.date, items: attending(schedule.day(query.date)) };
      const { slots, calendar: dates, periods } = store.get();
      return slotAttendance(slots, dates, periods, query);
    },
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
    overlayEdits: () => overlayEdits(baseSlots, termOverlay(source().overlay, source().term)),
    async overlay(op) {
      await init();
      const record = copySource(), term = record.term, before = record.overlay;
      if (op.op === 'undo') {
        if (record.overlayUndo?.term !== term) throw new Error('没有可以撤销的课表修改');
        record.overlay = record.overlayUndo.before;
        record.overlayUndo = undefined;
      } else {
        const current = termOverlay(before, term);
        const seed = JSON.stringify([draftOwner, ++draftNumber]);
        const id = Number.parseInt(hashText(seed), 36).toString(16).padStart(8, '0');
        const list = op.op === 'reset' ? [] : changeOverlay(current, op.op === 'ack' ? baseSlots : store.get().slots, op, id);
        record.overlay = { version: 2, terms: { ...before.terms, [term]: list } };
        record.overlayUndo = { term, before };
      }
      if (op.op === 'reset') record.edited = [...new Set([...record.edited ?? [], 'overlay:' + term])];
      await publishAfter(commit(record, scheduleState(record)));
    },
    exportOverlay: () => JSON.stringify(source().overlay, null, 2),
    async importOverlay(raw) {
      await init();
      const record = copySource(), term = record.term;
      const imported = readOverlay(raw, term);
      const before = record.overlay;
      record.overlay = { version: 2, terms: { ...before.terms, ...imported.terms } };
      record.overlayUndo = { term, before };
      record.edited = [...new Set([...record.edited ?? [], ...Object.keys(imported.terms).map(key => 'overlay:' + key)])];
      const { applied, issues } = applyOverlay(baseSlots, termOverlay(imported, term));
      await publishAfter(commit(record, scheduleState(record)));
      return { applied, issues };
    },
    async setTermStart(value) {
      await init();
      if (value !== null && !validDay(value)) throw new Error('请输入有效的开学日期');
      const record = copySource();
      record.termStarts = { ...record.termStarts, [record.term]: value === null ? null : mondayOf(value) };
      await publishAfter(commit(record, scheduleState(record)));
    },
    exportIcs(opts) {
      const active = store.get();
      if (!active.calendar?.termStart) throw new Error('请先设置开学日期');
      return exportIcs(allSessions(), clock.now(), opts?.reminderMinutes, active.calendar.termId, opts?.onSkipped);
    },
  };

  async function live<T>(operation: (() => Promise<T>) | undefined): Promise<T> {
    await init();
    if (demo) throw new Error('请退出演示模式后使用这项服务');
    const generation = epoch;
    const result = await (operation ? operation() : pendingFeature());
    if (generation !== epoch) throw new SessionExpiredError('jwxt', '账号或模式已切换，结果已过期');
    return result;
  }

  let mcpHandler: Promise<ReturnType<typeof createMcpHandler>> | undefined;
  async function mcpApp() {
    const view = assembleApp(host, options, () => demo);
    const input: CsvInputs = { ...options.mcpCsv };
    if (options.mcpFiles) {
      const files = options.mcpFiles, { csvEnv, csvKinds } = await import('./import/csv-workflow.ts');
      for (const kind of csvKinds) {
        const path = files.getEnv(csvEnv[kind]);
        if (path) input[kind] = await files.readFile(path);
      }
    }
    return Object.keys(input).length ? view.data!.csvView(input) : view;
  }

  function calculate(grades: AppState['grades'], opts: GradeQuery) {
    const state = store.get();
    const scheme = state.schemes.find(item => item.id === opts.scheme);
    if (!scheme) throw new Error('找不到所选成绩方案');
    const { cohort, gpaRule } = state.prefs;
    const rule = opts.rule && opts.rule !== 'auto' ? opts.rule : rules.effective(opts.rule ?? gpaRule, cohort);
    return computeGrades(grades, scheme, rule, rules, cohort, opts.terms);
  }
  const app: CoreApp = {
    state: store,
    init,
    ...(network?.sessions && { sessions: {
      list: () => demo ? [] : network.sessions!.list(),
      check: async site => {
        await init();
        if (demo) throw new Error('请退出演示模式后检查会话');
        const fence = sessionFence(site);
        const result = await network.sessions!.check(site);
        await writer.refresh();
        if (fence !== sessionFence(site)) throw staleWrite;
        patch(networkState());
        return result;
      },
      clear: async site => {
        await init();
        if (demo) throw new Error('请退出演示模式后清理会话');
        await network.sessions!.clear(site);
      },
    } }),
    auth: {
      ...loginFor('direct'),
      async logout(opts) {
        cancelLogin('direct');
        cancelLogin('webvpn');
        await init();
        await network?.auth.logout(opts);
        if (network?.records) return;
        await writer.transaction(() => {
          const selected = selectAccount(null);
          return { ...archive(), active: selected.record, inactive: [...selected.profiles], legacySessionHandled: true };
        }, () => true, result => {
            invalidate();
            saved = result.active;
            profiles = new Map(result.inactive);
            legacySessionHandled = true;
            restoreView({ ...networkState(), login: idleStep, vpnLogin: idleStep });
            automaticPublish();
          });
      },
      async forgetAccount(username) {
        for (const route of ['direct', 'webvpn'] as const) {
          if (loginTarget[route] === normalizeUsername(username)) loginGeneration[route]++;
        }
        await init();
        await network?.auth.forgetAccount(username);
        patch({ savedAccounts: network?.savedAccounts() ?? [] });
      },
      async check() {
        await init();
        if (demo) return 'ok';
        if (!network) return store.get().session.jwxt;
        const revision = epoch, fence = sessionFence('jwxt');
        if (checking?.generation === revision) return checking.result;
        const before = store.get().session;
        patch({ session: { ...before, jwxt: 'checking' } });
        const result = (async () => {
          try {
            const jwxt = await network.auth.check();
            await writer.refresh();
            if (fence !== sessionFence('jwxt')) throw staleWrite;
            if (revision !== epoch) throw new SessionExpiredError('jwxt', '账号或连接方式已切换');
            patch({ session: { ...network.session(), jwxt, checkedAt: now() } });
            return jwxt;
          } catch (error) {
            if (revision === epoch) patch({ session: before });
            throw error;
          }
        })().finally(() => { if (checking?.generation === revision) checking = undefined; });
        checking = { generation: revision, result };
        return result;
      },
    },
    vpn: loginFor('webvpn'),
    sync,
    diagnostics: {
      probe: (kind, query) => live(async () => {
        const { probe } = await import('./jwxt/diagnostics.ts');
        const channel = query?.channel ?? 'oa';
        const report = await probe({ jwxt: await newBatch(query?.term, true), rooms: app.rooms.meta, stats: () => client.stats(), now,
          notices: async () => (await app.notices.list!({ channel, refresh: true, pages: 1 })).length }, kind);
        return { ...report, persistence: store.get().persistence };
      }),
    },
    data: {
      async csvView(input, firstMonday) {
        if (!readOnly) await init();
        const { csvView } = await import('./import/csv-workflow.ts');
        return csvView(app, input, firstMonday, clock.now, () => now().slice(0, 10), calculate);
      },
      async exportCsv(kind, term) {
        await init();
        const { encodeCsv } = await import('./import/csv-workflow.ts');
        const record = source(), state = store.get();
        const requested = term ?? record.term;
        const current = requested === record.term;
        const archived = current ? undefined : record.history?.[requested];
        const slots = current ? state.slots : applyOverlay(applyAdjustments(archived?.schedule?.slots ?? [],
          record.prefs.applyAdjustments ? archived?.adjustments?.items ?? [] : []).slots, termOverlay(record.overlay, requested)).slots;
        return encodeCsv(kind, { schedule: slots, grades: record.schoolGrades,
          exams: current ? state.exams : archived?.exams ?? [] }, requested);
      },
    },
    schedule,
    grades: {
      rules: () => rules.info,
      effectiveRule: () => rules.effective(source().prefs.gpaRule, source().prefs.cohort),
      pointOf: (grade, rule) => rules.pointOf(grade, rule, source().prefs.cohort),
      compute: opts => calculate(store.get().grades, opts),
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
        record.edited = [...new Set([...record.edited ?? [], 'scheme:' + id])];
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
      search: query => live(async () => {
        const { searchRooms } = await import('./rooms/search.ts');
        return searchRooms(app.rooms, store.get().calendar?.termStart ?? null, query);
      }),
      meta: () => live(async () => (await roomsModule()).meta()),
      query: query => live(async () => (await roomsModule()).query(query)),
      day: (date, building) => live(async () => (await roomsModule()).day(date, building)),
    },
    notices: {
      async dismissStorageReset() {
        const notice = store.get().storageReset;
        await init();
        if (!notice) return;
        const generation = storageGeneration;
        await writer.transaction(() => ({ ...archive(), storageReset: undefined, storageResetAcknowledged: true }),
          () => generation === storageGeneration && sameReset(notice, storageReset), () => {
          storageReset = undefined;
          storageResetAcknowledged = true;
          patch({ storageReset });
        });
      },
      refresh: opts => noticeAction(async () => { if (!demo) await (await noticesModule()).refresh(opts); }),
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
        return noticeAction(async () => {
          const detail = await (await noticesModule()).detail(id);
          return { ...detail, read: store.get().notices.find(item => item.id === id)?.read ?? detail.read };
        });
      },
      image: id => noticeAction(async () => demo ? pendingFeature() : (await noticesModule()).image(id)),
      markRead(id) {
        const notices = store.get().notices.map(item => item.id === id ? { ...item, read: true } : item);
        if (demo) {
          demo.state = { ...demo.state, notices };
          const detail = demo.details.get(id);
          if (detail) demo.details.set(id, { ...detail, read: true });
        } else {
          customNotices?.markRead(id);
          saved = { ...saved, notices };
          void writer.save().catch(() => {});
        }
        patch({ notices });
      },
      list: query => noticeAction(async () => {
        const module = await noticesModule();
        if (!demo && module.list) return module.list(query);
        if (!demo && (query.refresh || query.more)) await module.refresh({ more: query.more });
        return store.get().notices.filter(item => item.source === noticeSource(query.channel) && noticeMatchesText(item, query.keyword ?? ''));
      }),
      catalog: () => customNotices?.catalog?.() ?? customNotices?.channels() ?? noticeCatalog(saved.noticeMeta?.oaNames),
      watch: channel => noticeAction(async () => demo ? [] : await (await noticesModule()).watch?.(channel) ?? []),
      matches: since => noticeAction(async () => demo ? [] : await (await noticesModule()).matches?.(since) ?? []),
      subscribe: (keyword, sources, options) => noticeAction(async () => {
        if (demo) return pendingFeature();
        const item = await (await noticesModule()).subscribe(keyword, sources, options);
        return item;
      }),
      unsubscribe: id => noticeAction(async () => {
        if (demo) return;
        saved = { ...saved, edited: [...new Set([...saved.edited ?? [], 'subscription:' + id])] };
        await (await noticesModule()).unsubscribe(id);
      }),
      channels: () => customNotices?.channels() ?? noticeChannels(),
    },
    plan: { courses(query) {
      const { completion, plan, schoolGrades, schoolSlots } = source();
      return selectPlanCourses(renderCompletion(completion, plan, schoolGrades, schoolSlots, false)?.groups ?? [], query);
    } },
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
        const revision = epoch;
        const result = !demo && modules.network ? await modules.network.check() : { items: [] };
        if (revision !== epoch) throw new SessionExpiredError('jwxt', '账号或模式已切换，检查结果已过期');
        if (result.items.length) {
          const { campusReachable } = await import('./network/index.ts');
          if (revision === epoch) patch({ network: { online: store.get().network.online, campus: campusReachable(result.items), lastCheck: now() } });
        }
        return result;
      },
      setRoute: route => setSetting('route', route),
    },
    settings: { set: setSetting },
    demo: {
      async enter() {
        await init();
        const { createDemo } = await import('./demo/index.ts');
        if (demo) return;
        cancelLogin('direct');
        cancelLogin('webvpn');
        network?.fence?.();
        invalidate();
        demo = createDemo(clock.now(), saved.prefs);
        restoreView();
        patch({ session: initialSession(), login: { step: 'idle' }, vpnLogin: { step: 'idle' }, update: null });
        await publish();
      },
      async exit() {
        await init();
        if (!demo) return;
        network?.fence?.();
        invalidate();
        demo = undefined;
        restoreView();
        patch({ session: network?.session() ?? initialSession() });
        await publish();
      },
    },
    update: {
      async check() {
        await init();
        const revision = epoch;
        const update = !demo && source().prefs.updateChannel !== 'off' && modules.update ? await modules.update.check() : null;
        if (revision !== epoch) return null;
        patch({ update });
        return update;
      },
    },
    widgets: { async publish() { await init(); await publish(); } },
    mcp: {
      handle(message) {
        mcpHandler ??= import('./mcp/index.ts').then(async m => {
          const view = await mcpApp();
          return m.createMcpHandler(view, view.init);
        });
        return mcpHandler.then(handle => handle(message));
      },
    },
    cli: { async run(argv, io) {
      if (store.get().ready) await writer.refresh();
      return (await import('./cli/index.ts')).runCli(app, argv, io);
    } },
    syncDiagnostics: () => ({ http: { ...syncDiagnosticsValue.http }, emap: { ...syncDiagnosticsValue.emap } }),
  };
  function subscribeHost() {
    host.on(event => {
      if (event.type === 'storeChanged') {
        if (event.names.includes(STATE_KEY)) {
          if (store.get().ready) {
            void writer.refresh(true).catch(() => {});
          } else pendingStateChange = true;
        }
        if (event.names.includes(ROOM_META_KEY)) void roomScope?.then(module => module.reloadMeta?.()).catch(() => {});
      }
      if (event.type === 'storageReset') {
        const notice = { reason: event.reason, at: now() };
        if (!store.get().ready) {
          pendingReset = notice;
        } else {
          const task = resetStorage(notice).finally(() => { if (resetting === task) resetting = undefined; });
          resetting = task;
          void task.catch(() => {});
        }
      }
      if (!store.get().ready) return;
      if (event.type === 'network') patch({ network: { ...store.get().network, online: event.online } });
      if (event.type === 'resume') void resume().catch(() => {});
      if (event.type === 'pause') {
        void publishAfter(writer.flush()).catch(() => {});
        void customNotices?.flush?.().catch(() => {});
      }
    });
  }
  return app;
}

const sameReset = (a: AppState['storageReset'], b: AppState['storageReset']) => a?.at === b?.at && a?.reason === b?.reason;
