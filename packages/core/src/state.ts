import { fromEntries } from './compat.ts';
import type { AppState, Calendar, Exam, Grade, ModuleId, ModuleStatus, OfficialGpa, Period, Prefs, Scheme, SessionSite, Store } from './api.ts';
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
  updateCheckRevision?: string;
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
  examTerm?: string;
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
export function hasLegacySchedule(record?: SavedState): record is SavedState & { migration: MigrationReport } {
  return !!record?.migration && !record.migration.scheduleClaimed && record.migration.imported.includes('data/schedule_overlay.json') &&
    Object.values(record.overlay.terms).some(ops => ops.length);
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

export class StorageConflict extends Error {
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

export function createPersist(storage: HostBridge['store'], hasCas: HasCas, requireCurrent: () => void | Promise<void> = () => {}, verify = false): Persist & {
  setIfMissing(name: string, value: unknown): Promise<void>;
} {
  type CacheWrite = { cacheWrite: string; value: unknown };
  const stamped = (value: unknown): value is CacheWrite =>
    !!value && typeof value === 'object' && 'cacheWrite' in value;
  async function replace(name: string, value: unknown, mode: 'replace' | 'remove' | 'missing' = 'replace') {
    const atomic = await hasCas();
    if (!atomic) {
      if (mode !== 'missing' || await storage.get(name) === null) {
        await requireCurrent();
        if (mode === 'remove') await storage.delete(name);
        else if (verify) {
          const cacheWrite = stateWriterId();
          await storage.set(name, { cacheWrite, value });
          try { await requireCurrent(); }
          catch (error) {
            const latest = await storage.get(name);
            if (stamped(latest) && latest.cacheWrite === cacheWrite) await storage.delete(name);
            throw error;
          }
        } else await storage.set(name, value);
      }
      return;
    }
    await retryCas(async () => {
      const { value: latest, rev } = await storage.getVersioned!(name);
      await requireCurrent();
      if (mode === 'missing' && latest !== null) return rev;
      return storage.compareAndSet!(name, rev, value);
    });
  }
  return {
    async get<T>(name: string) {
      const value = await storage.get(name);
      return (verify && stamped(value) ? value.value : value) as T | null;
    },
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
  loginCommit?: string;
  sessionRevisions?: Partial<Record<'direct' | 'webvpn' | 'cas' | 'vpn', string>>;
  auxiliary?: Record<string, unknown>;
  storageGeneration?: number;
  credentialRevisions?: Record<string, string>;
  sessionClearRevisions?: Partial<Record<SessionSite, string>>;
  legacyMigrationBlocked?: boolean;
  legacySessionHandled?: boolean;
  forgotten?: string[];
  storageReset?: AppState['storageReset'];
  storageResetAcknowledged?: boolean;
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
export type StateGuard = (snapshot?: StateArchive) => boolean;
type DiskRead = { value: DiskState; rev?: number };
const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
export const staleWrite = Object.assign(new Error('本地存储已重置或会话已切换，旧改动已过期'), { code: 'io' as const });

function asArchive(snapshot: DiskState): StateArchive {
  return snapshot?.version === 2 ? snapshot : { version: 2, active: snapshot ?? { ...blankSaved(), termSyncedAt: {} }, inactive: [] };
}
const sameWrite = (a: DiskState, b: DiskState) =>
  a?.version === 2 && b?.version === 2 && a.writeId && b.writeId
    ? a.rev === b.rev && a.writeId === b.writeId
    : equal(a, b);

// Multiple adapters in one JS realm can address the same encrypted directory.
let writes = Promise.resolve();
export const waitForStateWrites = () => writes;
export const stateWriterId = () => Math.random().toString(36).slice(2);

export const abort = Symbol('abort');
type Rollback = (latest: StateArchive) => StateArchive;
export type StateReduction = (latest: StateArchive, context: {
  empty: boolean;
  cancelIf(predicate: () => boolean, rollback: Rollback): void;
}) => StateArchive | typeof abort;
class InvalidReduction {
  readonly error: unknown;
  constructor(error: unknown) { this.error = error; }
}
type Retry = boolean | string;

export function createStateWriter(storage: HostBridge['store'], hasCas: HasCas, normalize: (archive: StateArchive) => StateArchive,
  report: (status: CoreState['persistence']) => void, adopt: (snapshot: StateArchive, external: boolean) => Promise<void>) {
  let committed: DiskRead = { value: null };
  let current: StateArchive | undefined;
  let observing: Promise<boolean> | undefined;
  let writing = false, tail = Promise.resolve(), sequence = 0;
  let failed: { op: StateReduction; retry: Retry }[] = [];
  const id = stateWriterId();
  const firstGeneration = Date.now() * 1024 + Math.floor(Math.random() * 1024);
  const sameRead = (a: DiskRead, b: DiskRead) => a.rev === b.rev && sameWrite(a.value, b.value);
  function archiveAt(latest: DiskRead): StateArchive {
    if (current && sameRead(committed, latest)) return current;
    const next = asArchive(latest.value);
    if (latest.value !== null) return normalize(next);
    const previous = current?.storageGeneration ?? 0;
    const cleared = committed.value !== null || !!latest.rev || current?.legacyMigrationBlocked;
    const storageGeneration = latest.rev ?? (committed.value !== null ? Math.max(previous + 1, firstGeneration) : previous);
    return { ...next, storageGeneration, legacyMigrationBlocked: cleared || undefined, legacySessionHandled: cleared || undefined };
  }
  function overwritten(latest: DiskRead) {
    if (latest.rev !== undefined || sameRead(committed, latest)) return false;
    const before = asArchive(committed.value), after = asArchive(latest.value);
    return latest.value !== null && !!before.writeId && (before.storageGeneration ?? 0) === (after.storageGeneration ?? 0) && (after.rev === undefined || after.rev <= before.rev! ||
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
  async function observe(latest: DiskRead) {
    if (current && sameRead(committed, latest)) return false;
    const next = archiveAt(latest);
    const conflict = overwritten(latest);
    // 代次缺省与 0 是同一代（旧档案、不认识这个字段的写入方）；只有真的清盘才丢弃待重试的改动。
    if (current && (next.storageGeneration ?? 0) !== (current.storageGeneration ?? 0)) failed = [];
    committed = latest;
    current = next;
    await adopt(next, true);
    if (conflict) report({ state: 'error', message: new StorageConflict().message });
    return true;
  }

  async function write(change: StateArchive, latest: DiskRead): Promise<DiskRead | null> {
    const previous = asArchive(latest.value);
    const next = { ...change, rev: (previous.rev ?? 0) + 1, writeId: id + ':' + ++sequence,
      parentWriteId: previous.writeId };
    if (latest.rev !== undefined) {
      const rev = await storage.compareAndSet!(STATE_KEY, latest.rev, next);
      return rev === null ? null : { value: next, rev };
    }
    if (!sameRead(latest, await load())) throw new StorageConflict();
    await storage.set(STATE_KEY, next);
    if (!sameWrite(next, await storage.get(STATE_KEY) as DiskState)) throw new StorageConflict();
    return { value: next };
  }

  async function apply(op: StateReduction) {
    return retryCas(async () => {
      const latest = await load();
      const conflict = overwritten(latest);
      await observe(latest);
      if (conflict) throw new StorageConflict();
      const original = current!;
      let cancellation: { predicate: () => boolean; rollback: Rollback } | undefined;
      let change: StateArchive | typeof abort;
      try {
        change = op(original, { empty: latest.value === null, cancelIf: (predicate, rollback) => { cancellation = { predicate, rollback }; } });
      } catch (error) { throw new InvalidReduction(error); }
      if (change === abort || change === original) return change === abort ? undefined : original;
      const written = await write(change, latest);
      if (!written) return null;
      if (cancellation) {
        const { predicate, rollback } = cancellation;
        let newest = await load();
        if (predicate()) {
          const reverted = await retryCas(async () => {
            const snapshot = archiveAt(newest), reverted = rollback(snapshot);
            if (reverted === snapshot) return newest;
            const committed = await write(reverted, newest);
            if (!committed) newest = await load();
            return committed;
          });
          await observe(reverted);
          return undefined;
        }
        if (!sameRead(written, newest)) {
          await observe(newest);
          return current;
        }
      }
      const next = written.value as StateArchive;
      committed = written;
      current = next;
      await adopt(next, false);
      return next;
    });
  }

  function reportSaved() {
    report(failed.length ? { state: 'error', message: '改动尚未保存，将在应用暂停时重试' } : { state: 'saved' });
  }

  function commit(op: StateReduction, retry: Retry = false) {
    return enqueue(async () => {
      report({ state: 'pending' });
      const supersede = () => {
        if (typeof retry === 'string') failed = failed.filter(item => item.retry !== retry);
      };
      try {
        const result = await apply(op);
        if (result) supersede();
        reportSaved();
        return result;
      } catch (error) {
        if (error instanceof InvalidReduction) { reportSaved(); throw error.error; }
        if (retry && !(error instanceof StorageConflict)) {
          supersede();
          failed.push({ op, retry });
        }
        report({ state: 'error', message: error instanceof StorageConflict ? error.message :
          retry ? '改动尚未保存，将在应用暂停时重试' : '改动尚未保存' });
        throw error;
      }
    });
  }

  return { commit, load, archiveAt, sameRead,
    async flush() {
      await enqueue(async () => {
        if (!failed.length) return;
        for (const entry of failed) {
          try { await apply(entry.op); }
          catch (error) { if (!(error instanceof InvalidReduction)) throw error; }
          failed = failed.filter(item => item !== entry);
        }
        reportSaved();
      });
    },
    async requireGeneration(expected: number, guard?: StateGuard) {
      const head = archiveAt(await load());
      if ((head.storageGeneration ?? 0) !== expected || guard && !guard(head)) throw staleWrite;
    },
    afterWrites: async () => await hasCas() ? tail : writes,
    refresh(external = false) {
      const refresh = () => load().then(observe);
      if (external) return enqueue(refresh);
      return observing ?? (writing ? Promise.resolve(false) : observing = refresh().finally(() => { observing = undefined; }));
    },
    restore(snapshot: DiskRead, normalized: StateArchive) { committed = snapshot; current = normalized; },
    reset(notice?: NonNullable<AppState['storageReset']>) {
      return commit((latest, { empty }) => empty ? {
        ...latest, storageGeneration: latest.storageGeneration || firstGeneration,
        legacyMigrationBlocked: true, legacySessionHandled: true, storageReset: notice,
      } : latest);
    },
  };
}
