import type { AppState, Calendar, Exam, Grade, ModuleId, ModuleStatus, OfficialGpa, Period, Prefs, Scheme, Store } from './api.ts';
import type { HostBridge } from './host.ts';
import type { Persist } from './internal.ts';
import type { CompletionData, PlanData } from './jwxt/plan.ts';
import type { MigrationReport } from './migrate/index.ts';
import type { TimetableAdjustment, TimetableSlot } from './timetable/index.ts';
import { defaultPeriods } from './timetable/index.ts';
import type { OverlayDoc } from './timetable/overlay.ts';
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

export interface SavedState {
  version: 1;
  account: AppState['account'];
  prefs: Prefs;
  explicitCohort: boolean;
  migration?: MigrationReport;
  term: string;
  termStart: string | null;
  schoolCalendar: Calendar | null;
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
  return { version: 1, account: null, prefs, explicitCohort: false, term: '', termStart: null, schoolCalendar: null,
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
export function createState() {
  let value = blankState();
  const listeners = new Set<(next: AppState, previous: AppState) => void>();
  const store: Store<AppState> = {
    get: () => value,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  return { store, patch(partial: Partial<AppState>) {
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

export function createStateWriter(persist: Persist, read: () => SavedState) {
  let queued: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let complete: (() => void) | undefined;
  let failed: ((error: unknown) => void) | undefined;
  let backlog: Promise<void> = Promise.resolve();
  function flush(): Promise<void> {
    if (!queued) return backlog;
    clearTimeout(timer);
    const resolve = complete!, reject = failed!, snapshot = read();
    queued = undefined;
    const write = backlog.then(() => persist.set(STATE_KEY, snapshot));
    backlog = write.then(resolve, reject);
    return write;
  }
  function save(): Promise<void> {
    if (!queued) {
      queued = new Promise((resolve, reject) => { complete = resolve; failed = reject; });
      timer = setTimeout(() => { void flush().catch(() => {}); }, 16);
    }
    return queued;
  }
  return { save, flush };
}
