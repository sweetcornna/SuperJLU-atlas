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

type TermData = Pick<JwxtResult, 'schedule' | 'calendar' | 'exams' | 'adjustments'>;
export type TermSyncTimes = Partial<Record<keyof TermData, string>>;
export type ArchivedTerm = Partial<TermData> & { syncedAt?: TermSyncTimes };
export interface SavedState {
  version: 1;
  account: AppState['account'];
  prefs: Prefs;
  explicitCohort: boolean;
  migration?: MigrationReport;
  edited?: string[];
  noticeMeta?: Omit<NoticeCache, 'items' | 'subscriptions'>;
  term: string;
  termSyncedAt?: TermSyncTimes;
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
  return { version: 1, account: null, prefs, explicitCohort: false, term: '', termSyncedAt: {}, termStarts: {}, schoolCalendar: null,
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
export type CoreState = AppState & { persistence: NonNullable<AppState['persistence']> };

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

type HasCas = () => Promise<boolean>;

class StorageConflict extends Error {
  readonly code = 'io';
  constructor() { super('本地存储发生写入冲突，改动尚未安全保存'); }
}

async function retryCas<T>(attempt: () => Promise<T | null>): Promise<T> {
  for (let delay = 0; delay <= 32; delay = delay ? delay * 2 : 2) {
    if (delay && typeof setTimeout === 'function') await new Promise(resolve => setTimeout(resolve, delay));
    const result = await attempt();
    if (result !== null) return result;
  }
  throw new StorageConflict();
}

export function createPersist(storage: HostBridge['store'], hasCas: HasCas, requireCurrent = () => {}): Persist & {
  setIfMissing(name: string, value: unknown): Promise<void>;
} {
  async function replace(name: string, value: unknown, mode: 'replace' | 'remove' | 'missing' = 'replace') {
    const atomic = await hasCas();
    requireCurrent();
    if (!atomic) {
      if (mode === 'remove') await storage.delete(name);
      else if (mode !== 'missing' || await storage.get(name) === null) {
        requireCurrent();
        await storage.set(name, value);
      }
      return;
    }
    await retryCas(async () => {
      requireCurrent();
      const { value: latest, rev } = await storage.getVersioned!(name);
      requireCurrent();
      if (mode === 'missing' && latest !== null) return rev;
      return storage.compareAndSet!(name, rev, value);
    });
  }
  return {
    async get<T>(name: string) { return await storage.get(name) as T | null; },
    set: (name, value) => replace(name, value),
    delete: name => replace(name, null, 'remove'),
    setIfMissing: (name, value) => replace(name, value, 'missing'),
  };
}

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
  parentWriteId?: string;
  active: SavedState;
  inactive: [string | null, SavedState][];
  migrationOwner?: string | null;
  auth?: { session: SessionRecord; credentials: CredentialRecord | null };
  credentialRevisions?: Record<string, string>;
  legacyMigrationBlocked?: boolean;
  legacySessionHandled?: boolean;
  forgotten?: string[];
  storageReset?: AppState['storageReset'];
}

export function normalizeSaved(record: SavedState, at: string): SavedState {
  const { termStart, ...rest } = record;
  const term = record.term || record.schoolCalendar?.termId || '';
  const sync = restoreStatuses(record.sync, at);
  // Earlier snapshots could say 'ok' for an empty timetable never fetched for this term.
  const termSyncedAt = record.termSyncedAt ?? {};
  if (!record.termSyncedAt && term) {
    for (const [key, hasData] of [
      ['schedule', !!record.schoolSlots?.length], ['calendar', record.schoolCalendar?.termId === term],
      ['adjustments', record.adjustments?.term === term && !!record.adjustments.items.length], ['exams', !!record.exams?.length],
    ] as const) {
      const status = sync[key];
      if (status.status !== 'ok') continue;
      if (hasData && status.at) termSyncedAt[key] = status.at;
      else sync[key] = { status: 'stale', at: null };
    }
  }
  return { ...blankSaved(), ...rest, term, termSyncedAt, prefs: { ...defaultPrefs(), ...record.prefs },
    termStarts: { ...(termStart ? { [term]: termStart } : {}), ...record.termStarts }, sync,
    // F-3：已持久化的个人课表修改与撤销快照在加载时清洗，备份导出与撤销都读取清洗后的记录
    overlay: cleanSavedOverlay(record.overlay ?? blankSaved().overlay),
    ...(record.overlayUndo ? { overlayUndo: { term: record.overlayUndo.term, before: cleanSavedOverlay(record.overlayUndo.before) } } : {}) };
}

type DiskState = SavedState | StateArchive | null;
type DiskRead = { value: DiskState; rev?: number };
const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const resetWriteError = { code: 'io', message: '本地存储已重置，旧改动未保存' } as const;

export function replayCredentials(base: CredentialRecord | null | undefined, local: CredentialRecord | null,
  latest: CredentialRecord | null | undefined, forgotten?: string) {
  const before = new Map(base?.accounts?.map(item => [item.username, item.password]));
  const changed = new Map(local?.accounts?.map(item => [item.username, item.password]));
  const accounts = new Map(latest?.accounts?.map(item => [item.username, item.password]));
  for (const username of before.keys()) if (!changed.has(username)) accounts.delete(username);
  for (const [username, password] of changed) if (before.get(username) !== password) accounts.set(username, password);
  if (forgotten !== undefined) accounts.delete(forgotten);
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

export function createStateWriter(storage: HostBridge['store'], hasCas: HasCas, read: () => StateArchive,
  report: (status: CoreState['persistence']) => void, adopt: (snapshot: StateArchive) => Promise<void>) {
  let waiting: { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0, persisted = 0, sequence = 0;
  let committed: DiskRead = { value: null };
  let baseline: StateArchive;
  let observing: Promise<boolean> | undefined;
  let writing = false;
  let tail = Promise.resolve();
  let generation = 0;
  const id = stateWriterId();
  const failed = (message = '改动尚未保存，将在应用暂停时重试') => report({ state: 'error', message });
  const sameRead = (a: DiskRead, b: DiskRead) => a.rev === undefined ? sameWrite(a.value, b.value) : a.rev === b.rev;
  function overwritten(latest: DiskRead) {
    if (latest.rev !== undefined || sameRead(committed, latest)) return false;
    const before = asArchive(committed.value), after = asArchive(latest.value);
    return !!before.writeId && (after.rev === undefined || after.rev <= before.rev! ||
      after.rev === before.rev! + 1 && !!after.parentWriteId && after.parentWriteId !== before.writeId);
  }

  async function load(): Promise<DiskRead> {
    if (await hasCas()) return await storage.getVersioned!(STATE_KEY) as DiskRead;
    return { value: await storage.get(STATE_KEY) as DiskState };
  }

  async function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const atomic = await hasCas();
    const result = (atomic ? tail : writes).then(async () => {
      writing = true;
      try { await observing; return await task(); }
      finally { writing = false; }
    });
    const done = result.then(() => {}, () => {});
    if (atomic) tail = done;
    else writes = done;
    return result;
  }

  async function merge(latest: DiskRead): Promise<boolean> {
    if (sameRead(committed, latest)) return false;
    const next = asArchive(latest.value);
    const { replayArchive } = await import('./state-replay.ts');
    const merged = replayArchive(baseline, read(), next);
    committed = latest;
    baseline = next;
    await adopt(merged);
    return true;
  }

  function observe(): Promise<boolean> {
    return observing ??= load().then(async latest => {
      const conflict = overwritten(latest);
      const changed = await merge(latest);
      if (conflict) failed(new StorageConflict().message);
      return changed;
    }).finally(() => { observing = undefined; });
  }

  async function write(snapshot: StateArchive, expected: DiskRead): Promise<boolean> {
    const original = generation;
    const previous = asArchive(expected.value);
    const next = { ...snapshot, rev: (previous.rev ?? 0) + 1, writeId: id + ':' + ++sequence,
      parentWriteId: previous.writeId };
    if (expected.rev !== undefined) {
      const rev = await storage.compareAndSet!(STATE_KEY, expected.rev, next);
      if (rev === null) return false;
      committed = { value: next, rev };
      return true;
    }
    if (!sameRead(expected, await load())) throw new StorageConflict();
    if (original !== generation) throw resetWriteError;
    await storage.set(STATE_KEY, next);
    const actual = await storage.get(STATE_KEY) as DiskState;
    if (!sameWrite(next, actual)) throw new StorageConflict();
    committed = { value: next };
    return true;
  }

  function update<T extends { snapshot: StateArchive }>(build: (latest: DiskRead) => T | false): Promise<T | false> {
    return retryCas(async () => {
      const latest = await load();
      const conflict = overwritten(latest);
      await merge(latest);
      if (conflict) throw new StorageConflict();
      const change = build(latest);
      if (!change) return false;
      return await write(change.snapshot, latest) ? change : null;
    });
  }

  function flush(): Promise<void> {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const pending = waiting;
    waiting = undefined;
    const original = generation;
    const task = enqueue(async () => {
      if (original !== generation) throw resetWriteError;
      if (revision <= persisted) return;
      try {
        const change = await update(() => original === generation && { current: revision, snapshot: read() });
        if (original !== generation) throw resetWriteError;
        if (!change) return;
        baseline = change.snapshot;
        persisted = change.current;
        if (revision === persisted) report({ state: 'saved' });
      } catch (error) {
        if (original === generation) failed(error instanceof StorageConflict ? error.message : undefined);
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

  function transaction(build: () => StateArchive, valid: (atomicRebase?: boolean) => boolean,
    activate: (snapshot: StateArchive) => void | Promise<void>): Promise<boolean> {
    const original = generation;
    return enqueue(async () => {
      if (original !== generation || !valid()) return false;
      const change = await update(latest => original === generation && valid(latest.rev !== undefined) &&
        { current: revision, latest, local: read(), snapshot: build() });
      if (!change || original !== generation) return false;
      const { current, latest: previous, local, snapshot } = change;
      if (!valid(previous.rev !== undefined)) {
        const latest = await load();
        if (sameRead(committed, latest)) await write(asArchive(previous.value), latest);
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
    }).catch(error => {
      if (original === generation && error instanceof StorageConflict) failed(error.message);
      throw error;
    });
  }

  function discard() {
    generation++;
    persisted = revision;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    waiting?.reject(resetWriteError);
    waiting = undefined;
  }

  return { stage, save, flush, transaction, load, discard,
    afterWrites: async () => await hasCas() ? tail : writes,
    refresh: (external = false) => external ? enqueue(observe) : writing ? Promise.resolve(false) : observe(),
    restore(snapshot: DiskRead, normalized: StateArchive) { committed = snapshot; baseline = normalized; },
    reset() {
      discard();
      return enqueue(async () => {
        committed = await load();
        baseline = asArchive(committed.value);
        await adopt(baseline);
      });
    },
  };
}
