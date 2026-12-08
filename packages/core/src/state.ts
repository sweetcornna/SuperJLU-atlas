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
export const initialStatuses = () => Object.fromEntries(moduleIds.map(module => [module, { status: 'idle', at: null }])) as AppState['sync'];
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
  return Object.fromEntries(moduleIds.map(module => {
    const previous: ModuleStatus | undefined = statuses[module];
    return [module, previous?.status === 'running' ? { status: 'stale', at } : previous ?? { status: 'idle', at: null }];
  })) as AppState['sync'];
}

export interface StateArchive {
  version: 2;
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

const activeWrites = new WeakMap<HostBridge['store'], Promise<unknown>>();
export const waitForStateWrites = (storage: HostBridge['store']) => activeWrites.get(storage);

export function createStateWriter(storage: HostBridge['store'], read: () => StateArchive,
  report: (status: CoreState['persistence']) => void) {
  let waiting: { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0, persisted = 0;
  let committed: unknown;
  let needsRepair = false;
  let queue = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task);
    queue = result.then(() => {}, () => {});
    activeWrites.set(storage, queue);
    return result;
  }

  function flush(): Promise<void> {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const pending = waiting;
    waiting = undefined;
    const write = enqueue(async () => {
      const sequence = revision;
      if (sequence <= persisted && !needsRepair) return;
      const snapshot = read();
      try {
        await storage.set(STATE_KEY, snapshot);
        committed = snapshot;
        needsRepair = false;
        persisted = sequence;
        if (revision === sequence) report({ state: 'saved' });
      } catch (error) {
        report({ state: 'error', message: '改动尚未保存，将在应用暂停时重试' });
        throw error;
      }
    });
    if (pending) void write.then(pending.resolve, pending.reject);
    return write;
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

  function transaction(build: () => StateArchive, valid: () => boolean, activate: () => void): Promise<boolean> {
    return enqueue(async () => {
      if (!valid()) return false;
      const sequence = revision;
      const snapshot = build();
      await storage.set(STATE_KEY, snapshot);
      if (!valid()) {
        try {
          if (committed === null || committed === undefined) await storage.delete(STATE_KEY);
          else await storage.set(STATE_KEY, committed);
        } catch (error) {
          needsRepair = true;
          report({ state: 'error', message: '取消登录后的存储恢复失败，将在应用暂停时重试' });
          throw error;
        }
        return false;
      }
      committed = snapshot;
      needsRepair = false;
      persisted = sequence;
      activate();
      if (revision === sequence) report({ state: 'saved' });
      else void save().catch(() => {});
      return true;
    });
  }

  return { stage, save, flush, transaction, restore(snapshot: unknown) { committed = snapshot; } };
}
