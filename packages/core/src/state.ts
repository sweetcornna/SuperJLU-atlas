import { fromEntries } from './compat.ts';
import type { AppState, Calendar, Exam, Grade, ModuleId, ModuleStatus, OfficialGpa, Period, Prefs, Scheme, Store } from './api.ts';
import type { HostBridge } from './host.ts';
import type { Persist } from './internal.ts';
import type { JwxtResult } from './jwxt/index.ts';
import type { CompletionData, PlanData } from './jwxt/plan.ts';
import type { CredentialRecord } from './auth/credentials.ts';
import type { SessionRecord } from './auth/sessions.ts';
import type { NoticeCache } from './notices/index.ts';
import type { MigrationReport } from './migrate/index.ts';
import type { TimetableAdjustment, TimetableSlot } from './timetable/index.ts';
import { defaultPeriods } from './timetable/index.ts';
import type { OverlayDoc } from './timetable/overlay.ts';
import { cleanSavedOverlay } from './timetable/overlay.ts';
import { builtinSchemes } from './grades/index.ts';

export const STATE_KEY = 'core_state';
export const moduleIds: ModuleId[] = ['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'];
export const initialStatuses = () => fromEntries(moduleIds.map(module => [module, { status: 'idle', at: null }])) as AppState['sync'];
export const initialSession = (): AppState['session'] => ({ jwxt: 'none', vpn: 'none', checkedAt: null });
export const defaultPrefs = (): Prefs => ({
  theme: 'system', route: 'direct', gpaRule: 'auto', cohort: null, defaultScheme: 'comprehensive',
  applyAdjustments: true, classReminderMinutes: null, lockscreenNextClass: false, roomFavorites: [],
  noticeChannels: ['oa'], updateChannel: 'stable',
});

export type ArchivedTerm = Partial<Pick<JwxtResult, 'schedule' | 'calendar' | 'exams' | 'adjustments'>>;
export interface SavedState {
  version: 1;
  account: AppState['account'];
  prefs: Prefs;
  explicitCohort: boolean;
  migration?: MigrationReport;
  edited?: string[];
  noticeMeta?: Omit<NoticeCache, 'items' | 'subscriptions'>;
  term: string;
  termStart?: string | null; // Old single-account snapshots.
  termStarts: Record<string, string | null>;
  schoolCalendar: Calendar | null;
  history?: Record<string, ArchivedTerm>;
  periods: Period[];
  schoolSlots: TimetableSlot[];
  adjustments: { term: string; items: TimetableAdjustment[] };
  overlay: OverlayDoc;
  overlayUndo?: { term: string; before: OverlayDoc };
  schoolGrades: Grade[];
  imported?: { name: string; notes: string[]; grades: Grade[] };
  gradeSource: AppState['gradeSource'];
  schemes: Scheme[];
  exams: Exam[];
  officialGpa: OfficialGpa | null;
  completion: CompletionData | null;
  plan: PlanData | null;
  notices: AppState['notices'];
  subscriptions: AppState['subscriptions'];
  sync: AppState['sync'];
}
export function blankSaved(prefs = defaultPrefs()): SavedState {
  return { version: 1, account: null, prefs, explicitCohort: false, term: '', termStarts: {}, schoolCalendar: null,
    periods: [], schoolSlots: [], adjustments: { term: '', items: [] }, overlay: { version: 2, terms: {} }, schoolGrades: [],
    gradeSource: 'school', schemes: [], exams: [], officialGpa: null, completion: null, plan: null,
    notices: [], subscriptions: [], sync: initialStatuses() };
}
export function blankState(): AppState {
  return {
    ready: false, demo: false, account: null, savedAccounts: [], session: initialSession(), login: { step: 'idle' }, vpnLogin: { step: 'idle' },
    network: { online: true, campus: null, lastCheck: null }, prefs: defaultPrefs(), calendar: null, periods: defaultPeriods, slots: [],
    adjustments: [], grades: [], gradeSource: 'school', schemes: builtinSchemes, exams: [], officialGpa: null, completion: null,
    notices: [], subscriptions: [], sync: initialStatuses(), update: null,
  };
}
export type CoreState = AppState & { persistence: { state: 'saved' | 'pending' | 'error'; message?: string } };

export function createState() {
  let value: CoreState = { ...blankState(), persistence: { state: 'saved' } };
  const listeners = new Set<(next: CoreState, previous: CoreState) => void>();
  const store: Store<CoreState> = {
    get: () => value,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  return { store, patch(partial: Partial<CoreState>) {
    const previous = value;
    value = { ...previous, ...partial };
    for (const listener of listeners) listener(value, previous);
  } };
}

export const createPersist = (host: HostBridge): Persist => ({
  async get<T>(name: string) { return await host.store.get(name) as T | null; },
  set: (name, value) => host.store.set(name, value),
  delete: name => host.store.delete(name),
});

export function restoreStatuses(statuses: AppState['sync'], at: string): AppState['sync'] {
  return fromEntries(moduleIds.map(module => {
    const previous: ModuleStatus | undefined = statuses[module];
    return [module, previous?.status === 'running' ? { status: 'stale', at } : previous ?? { status: 'idle', at: null }];
  })) as AppState['sync'];
}

export interface StateArchive {
  version: 2;
  rev?: number;
  writeId?: string;
  active: SavedState;
  inactive: [string | null, SavedState][];
  migrationOwner?: string | null;
  auth?: { session: SessionRecord; credentials: CredentialRecord | null };
  legacySessionHandled?: boolean;
  forgotten?: string[];
}

export function normalizeSaved(record: SavedState, at: string): SavedState {
  const { termStart, ...rest } = record;
  return { ...blankSaved(), ...rest, term: record.term || record.schoolCalendar?.termId || '', prefs: { ...defaultPrefs(), ...record.prefs },
    termStarts: { ...(termStart ? { [record.term || record.schoolCalendar?.termId || '']: termStart } : {}), ...record.termStarts },
    sync: restoreStatuses(record.sync, at),
    // F-3：已持久化的个人课表修改与撤销快照在加载时清洗，备份导出与撤销都读取清洗后的记录
    overlay: cleanSavedOverlay(record.overlay ?? blankSaved().overlay),
    ...(record.overlayUndo ? { overlayUndo: { term: record.overlayUndo.term, before: cleanSavedOverlay(record.overlayUndo.before) } } : {}) };
}

type DiskState = SavedState | StateArchive | null;
const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function replayCredentials(base: CredentialRecord | null | undefined, local: CredentialRecord | null, latest: CredentialRecord | null | undefined) {
  const before = new Map(base?.accounts?.map(item => [item.username, item.password]));
  const changed = new Map(local?.accounts?.map(item => [item.username, item.password]));
  const accounts = new Map(latest?.accounts?.map(item => [item.username, item.password]));
  for (const username of before.keys()) if (!changed.has(username)) accounts.delete(username);
  for (const [username, password] of changed) if (before.get(username) !== password) accounts.set(username, password);
  const primary = local?.username !== base?.username ? local?.username : latest?.username;
  const ordered = [...accounts].map(([username, password]) => ({ username, password }));
  const index = ordered.findIndex(item => item.username === primary);
  if (index > 0) ordered.unshift(...ordered.splice(index, 1));
  return ordered.length ? { ...ordered[0], accounts: ordered } : null;
}

function asArchive(snapshot: DiskState): StateArchive {
  return snapshot?.version === 2 ? snapshot : { version: 2, active: snapshot ?? blankSaved(), inactive: [] };
}
const sameWrite = (a: DiskState, b: DiskState) =>
  a?.version === 2 && b?.version === 2 && a.writeId && b.writeId
    ? a.rev === b.rev && a.writeId === b.writeId
    : equal(a, b);

// Multiple adapters in one JS realm can address the same encrypted directory.
let writes = Promise.resolve();
export const waitForStateWrites = () => writes;
export const stateWriterId = () => Math.random().toString(36).slice(2);

export function createStateWriter(storage: HostBridge['store'], read: () => StateArchive,
  report: (status: CoreState['persistence']) => void, adopt: (snapshot: StateArchive) => Promise<void>) {
  let waiting: { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0, persisted = 0, sequence = 0;
  let committed: DiskState = null;
  let baseline: StateArchive;
  let observing: Promise<boolean> | undefined;
  let writing = false;
  const id = stateWriterId();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = writes.then(async () => {
      writing = true;
      try { return await task(); }
      finally { writing = false; }
    });
    writes = result.then(() => {}, () => {});
    return result;
  }

  function observe(): Promise<boolean> {
    if (observing) return observing;
    observing = (async () => {
      const latest = await storage.get(STATE_KEY) as DiskState;
      if (sameWrite(committed, latest)) return false;
      const next = asArchive(latest);
      const { replayArchive } = await import('./state-replay.ts');
      const merged = replayArchive(baseline, read(), next);
      committed = latest;
      baseline = next;
      await adopt(merged);
      return true;
    })().finally(() => { observing = undefined; });
    return observing;
  }

  async function write(snapshot: StateArchive) {
    const next = { ...snapshot, rev: (asArchive(committed).rev ?? 0) + 1, writeId: id + ':' + ++sequence };
    await storage.set(STATE_KEY, next);
    const actual = await storage.get(STATE_KEY) as DiskState;
    if (!sameWrite(next, actual)) throw { code: 'io', message: '本地存储写入未通过核验，请重新操作' };
    committed = next;
  }

  function flush(): Promise<void> {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const pending = waiting;
    waiting = undefined;
    const task = enqueue(async () => {
      if (revision <= persisted) return;
      try {
        await observe();
        const current = revision, snapshot = read();
        await write(snapshot);
        baseline = snapshot;
        persisted = current;
        if (revision === current) report({ state: 'saved' });
      } catch (error) {
        report({ state: 'error', message: '改动尚未保存，将在应用暂停时重试' });
        throw error;
      }
    });
    if (pending) void task.then(pending.resolve, pending.reject);
    return task;
  }

  function stage() {
    revision++;
    report({ state: 'pending' });
  }

  function save(): Promise<void> {
    stage();
    if (!waiting) {
      let resolve!: () => void, reject!: (error: unknown) => void;
      const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
      waiting = { promise, resolve, reject };
      const writePending = () => { if (waiting?.promise === promise) void flush().catch(() => {}); };
      if (typeof setTimeout === 'function') timer = setTimeout(writePending, 16);
      else void Promise.resolve().then(writePending);
    }
    return waiting.promise;
  }

  function transaction(build: () => StateArchive, valid: () => boolean, activate: (snapshot: StateArchive) => void | Promise<void>): Promise<boolean> {
    return enqueue(async () => {
      if (!valid()) return false;
      await observe();
      if (!valid()) return false;
      const current = revision, previous = asArchive(committed), local = read(), snapshot = build();
      await write(snapshot);
      if (!valid()) {
        if (sameWrite(committed, await storage.get(STATE_KEY) as DiskState)) await write(previous);
        return false;
      }
      let active = snapshot;
      if (revision !== current) {
        const { replayArchive } = await import('./state-replay.ts');
        active = replayArchive(local, read(), snapshot);
      }
      baseline = snapshot;
      persisted = current;
      await activate(active);
      if (revision === current) report({ state: 'saved' });
      else void save().catch(() => {});
      return true;
    });
  }

  return { stage, save, flush, transaction,
    refresh: () => writing ? Promise.resolve(false) : observe(),
    restore(snapshot: DiskState, normalized: StateArchive) { committed = snapshot; baseline = normalized; },
  };
}
