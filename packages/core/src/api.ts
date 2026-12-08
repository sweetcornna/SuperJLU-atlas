// SuperJLU 核心对外 API（v1，冻结；UI、MCP、CLI、小程序只通过它访问核心）。
// 原则：state 永远可同步读取（启动时从加密存储恢复，0 网络）；所有网络动作是显式方法，结果写回 state。
// 所有时间为 Asia/Shanghai 本地时间的 ISO 字符串；日期 YYYY-MM-DD。

import type { HostBridge } from './host.ts';

export interface Store<T> { get(): T; subscribe(fn: (v: T, prev: T) => void): () => void; }

// ---------- 领域类型 ----------
export interface Period { n: number; start: string /* HH:MM */; end: string; }
export interface Calendar { termId: string; termName: string; termStart: string | null; weeks: number; source: 'school' | 'user' | 'default'; }
export interface CourseSlot {             // 一门课在某星期某几节的固定安排（教务原始 + 个人修改合并后）
  id: string; name: string; teacher: string; place: string; weekday: 1|2|3|4|5|6|7;
  periods: [number, number]; weeks: number[]; color: string; source: 'school' | 'user'; note?: string;
}
export interface Session {                 // 具体某一天的一次课（已应用调课）
  slotId: string; date: string; start: string; end: string; week: number; name: string; place: string; teacher: string;
  periods: [number, number]; color: string; adjusted?: { kind: 'moved' | 'cancelled' | 'added'; detail: string };
}
export type AttendanceSession = Omit<Session, 'date'> & { date: string | null };
export interface Adjustment { id: string; kind: 'moved' | 'cancelled' | 'added' | 'teacher' | 'place'; course: string; detail: string; from?: { date: string; periods: [number, number] }; to?: { date: string; periods: [number, number]; place?: string }; }
export type OverlayOp =
  | { op: 'add'; slot: Omit<CourseSlot, 'id' | 'source' | 'color'> & { color?: string } }
  // week：只改这一周——同一次提交里隐藏该周并添加该周的副本，一次 undo 即可还原。
  | { op: 'edit'; id: string; patch: Partial<Omit<CourseSlot, 'id' | 'source'>>; week?: number }
  | { op: 'hide'; id: string; weeks?: number[] }
  | { op: 'ack'; id: string } | { op: 'detach'; id: string } | { op: 'remove'; id: string }
  | { op: 'undo' } | { op: 'reset' };

export interface Grade {
  key: string;                // 稳定键 = JSON [term,name,nature,ordinal]（兼容 v1 schemes.json）
  legacyKey: string;          // "term|name"
  term: string; name: string; code?: string; nature: string; category: string;
  credit: number; scoreText: string; score: number | null;   // score: 数值成绩（等级制按规则映射），无法解析为 null
  reportedPoint: number | null;                               // 教务给出的单科绩点（XFJD/JD/CJJD/KCJD）
  passFail: boolean;          // 通过/不通过 类
  retake?: 'failed-retake' | 'voluntary-retake' | null;
  builtin: Record<BuiltinSchemeId, boolean>;
}
export type BuiltinSchemeId = 'postgraduate' | 'scholarship' | 'comprehensive';
export interface Scheme { id: string; name: string; base: BuiltinSchemeId | null; overrides: Record<string, boolean>; builtin: boolean; }

export type GpaRuleId = 'jlu-2016' | 'jlu-new' | 'reported';
export interface GpaRuleInfo {
  id: GpaRuleId; label: string; summary: string;
  cohorts: { from?: number; to?: number } | null;   // 适用入学年级（含端点），null = 不按年级
  verified: boolean; source?: string;               // 规则是否已对照官方文件核实，及出处
}
export interface GradeTotals {
  rule: GpaRuleId; scheme: string; terms: string[] | 'all';
  credits: number; courses: number;
  weightedScore: number | null; gpa: number | null;
  excluded: { key: string; reason: 'pass-fail' | 'zero-credit' | 'unparseable' | 'not-selected' }[];
  estimatedPoints: number;    // 用规则换算（非教务给出）的门数
  warnings: string[];
}

export interface Exam { id: string; name: string; date: string | null; start: string | null; end: string | null; place: string; seat?: string; kind?: string; term?: string; status: 'upcoming' | 'ongoing' | 'finished' | 'unscheduled'; }
export interface OfficialGpa { source: string; items: { key: string; label: string; value: string }[]; fetchedAt: string; }
export interface PlanCourseDetails {
  nature?: string; category?: string; hours?: string; examType?: string; dept?: string; substituteFrom?: string; substituteTo?: string;
}
export interface PlanCourseView extends PlanCourseDetails {
  code: string; name: string; credit: number; status: string; term?: string; score?: string; group: string; groupCode: string;
}
export interface PlanCourseQuery { status?: string; term?: string; nature?: string; group?: string; }
export interface CompletionGroup { code: string; name: string; required: number; earned: number; inProgress: number; courses: Omit<PlanCourseView, 'group' | 'groupCode'>[]; children: CompletionGroup[]; }
export interface Completion { plan: string; totalRequired: number; totalEarned: number; groups: CompletionGroup[]; fetchedAt: string; }

export interface RoomMeta { campuses: { id: string; name: string }[]; buildings: { id: string; name: string; campusId: string }[]; types: { id: string; name: string }[]; fields?: { name: string; label: string }[]; }
export interface RoomQuery { date: string; periods: [number, number]; campusId: string; buildingIds?: string[]; minSeats?: number; excludeSpecial?: boolean; maxSeats?: number; minExamSeats?: number; maxExamSeats?: number; roomType?: string; extra?: Record<string, string>; }
export type RoomSort = 'name' | 'building' | 'seats' | 'exam_seats' | '-name' | '-building' | '-seats' | '-exam_seats';
export type RoomSearch = Omit<RoomQuery, 'date'> & { date?: string; weeks?: string; weekday?: number; sort?: RoomSort };
export interface RoomSearchResult { periods: [number, number]; items: Room[]; results: { date: string; items: Room[] }[]; }
export interface Room { id: string; name: string; building: string; campusId: string; seats: number | null; examSeats?: number | null; type: string; freeUntilPeriod?: number | null; }
export interface RoomDay { roomId: string; busy: number[]; }

export type NoticeSource = 'oa' | `college:${string}`;
export type NoticeChannel = NoticeSource | `oa:${string}`;
export interface NoticeQuery { channel: NoticeChannel; keyword?: string; refresh?: boolean; more?: boolean; pages?: number; }
export interface NoticeItem { id: string; source: NoticeSource; title: string; dept: string; publishedAt: string | null; pinned: boolean; url: string; read: boolean; matched: string[]; }
export interface NoticeDetail extends NoticeItem { html: string /* 已白名单清洗 */; text: string; attachments: { name: string; url: string }[]; images: { id: string; url: string }[]; }
export interface Subscription { id: string; keyword: string; sources: NoticeSource[] | 'all'; createdAt: string; keywords?: string[]; depts?: string[]; channel?: NoticeChannel; }
export type NoticeMatch = NoticeItem & { ruleId: string; keywordsHit: string[]; matchedAt: string };

export interface CampusLink { id: string; name: string; desc: string; url: string; needsVpnOffCampus: boolean; sso: boolean; }

export type SessionState = 'none' | 'ok' | 'expired' | 'checking';
export type SessionSite = 'jwxt' | 'vpn' | 'cas' | 'pay' | 'xsxk' | 'ilearn' | 'lib' | 'oa';
export interface SiteSession { id: SessionSite; name: string; state: SessionState | 'unknown'; checkedAt: string | null; }
export type ModuleId = 'schedule' | 'grades' | 'exams' | 'calendar' | 'periods' | 'officialGpa' | 'completion' | 'plan' | 'adjustments' | 'notices';
export interface ModuleStatus { status: 'idle' | 'running' | 'ok' | 'error' | 'stale'; at: string | null; error?: UserError; }
export interface UserError { code: 'offline' | 'session-expired' | 'need-vpn' | 'school-down' | 'parse' | 'denied' | 'rate-limited' | 'wrong-password' | 'need-second-factor' | 'internal'; message: string; detail?: string; }

export interface CaptchaChallenge { mime: 'image/jpeg' | 'image/png'; data: string; terminal?: string; }
export type LoginStep =
  | { step: 'idle' }
  | { step: 'submitting' }
  | { step: 'need-second-factor'; retry?: boolean; error?: string }
  | { step: 'sending-code' }
  | { step: 'code-sent'; error?: string }
  | { step: 'verifying' }
  | { step: 'success'; username: string }
  | { step: 'error'; error: UserError };

export interface Prefs {
  theme: 'system' | 'light' | 'dark';
  route: 'direct' | 'webvpn';
  gpaRule: GpaRuleId | 'auto';            // auto = 按入学年级选
  cohort: number | null;                  // 入学年级，默认由学号推断，可手改
  defaultScheme: string;
  applyAdjustments: boolean;
  classReminderMinutes: number | null;    // null = 关
  lockscreenNextClass: boolean;
  roomFavorites: string[];
  noticeChannels: NoticeSource[];
  updateChannel: 'stable' | 'off';
}

export interface AppState {
  ready: boolean;
  demo: boolean;
  account: { username: string; studentId?: string; name?: string } | null;
  savedAccounts: string[];
  session: { jwxt: SessionState; vpn: SessionState; checkedAt: string | null };
  login: LoginStep; vpnLogin: LoginStep;
  network: { online: boolean; campus: boolean | null; lastCheck: string | null };
  prefs: Prefs;
  calendar: Calendar | null; periods: Period[];
  slots: CourseSlot[]; adjustments: Adjustment[];
  grades: Grade[]; gradeSource: 'school' | 'import'; importedFile?: string;
  schemes: Scheme[];
  exams: Exam[]; officialGpa: OfficialGpa | null; completion: Completion | null;
  notices: NoticeItem[]; subscriptions: Subscription[];
  sync: Record<ModuleId, ModuleStatus>;
  update: { latest: string; url: string; notes: string } | null;
  legacyLoginNeedsConfirmation?: boolean; // 旧版离线资料已导入，会话需要重新登录
  storageReset?: { reason: 'key-missing' | 'corrupt'; at: string }; // 本地存储已重置，等待用户确认
  classReminderCoveredThrough?: string | null; // 宿主实际登记的最晚提醒日期 YYYY-MM-DD
  persistence?: {
    state: 'saved' | 'pending' | 'error'; message?: string;
    multiInstanceSafe?: boolean; warning?: string;
  }; // error 时 UI 提示"未保存"，pause 会重试
}

// ---------- API ----------
export type DiagnosticKind = 'explore' | 'gpa' | 'plan' | 'rooms' | 'oa';
export interface DiagnosticReport {
  probe: DiagnosticKind; at: string; requests: number; ms: number;
  checks: { name: string; state: 'ok' | 'session-expired' | 'parse' | 'network' | 'error'; rows?: number; httpStatus?: number }[];
  persistence?: AppState['persistence'];
}
export type CsvKind = 'schedule' | 'grades' | 'exams';
export type CsvInputs = Partial<Record<CsvKind, string>>; // 文件内容以 base64 传给核心
export interface CliFileIo {
  readFile?(path: string): Promise<string>;   // base64
  writeFile?(path: string, text: string): Promise<void>; // UTF-8
}

export interface SuperJLU {
  readonly state: Store<AppState>;
  init(): Promise<void>;                                  // 读加密存储 → state；首次运行做 v1 数据迁移；不联网
  auth: {
    start(username: string, password: string, remember: boolean): Promise<LoginStep>;
    captcha?(terminal?: boolean): Promise<CaptchaChallenge>;
    sendCode(captcha?: string): Promise<LoginStep>; verify(code: string): Promise<LoginStep>; cancel(): void | Promise<void> /* v1.1：可 await 等待取消落盘 */;
    logout(opts?: { forgetPassword?: boolean }): Promise<void>; forgetAccount(username: string): Promise<void>;
    check(): Promise<SessionState>;                       // 访问一次教务确认会话
  };
  vpn: {
    start(username: string, password: string, remember: boolean): Promise<LoginStep>;
    captcha?(terminal?: boolean): Promise<CaptchaChallenge>;
    sendCode(captcha?: string): Promise<LoginStep>; verify(code: string): Promise<LoginStep>;
    cancel(): void | Promise<void> /* v1.1：可 await 等待取消落盘 */;
  };
  sessions?: { list(): SiteSession[]; check(site: SessionSite): Promise<SiteSession>; clear(site: SessionSite): Promise<void>; };
  sync: { all(opts?: { force?: boolean; term?: string }): Promise<Record<ModuleId, ModuleStatus>>; module(m: ModuleId, opts?: { term?: string }): Promise<ModuleStatus>; };
  diagnostics?: { probe(kind: DiagnosticKind, opts?: { term?: string; channel?: NoticeChannel }): Promise<DiagnosticReport>; };
  data?: {
    csvView(input: CsvInputs, firstMonday?: string): Promise<SuperJLU>;
    exportCsv(kind: CsvKind, term?: string): Promise<string>;
  };
  schedule: {
    weekOf(date: string): number; currentWeek(): number | null;
    week(n: number): Session[]; day(date: string): Session[]; next(now?: string): Session | null;
    attendance?(query: { date: string } | { week: number; weekday?: number }): { date: string | null; items: AttendanceSession[] };
    overlayEdits?(): { id: string; op: string; name: string; issues: string[] }[];
    overlay(op: OverlayOp): Promise<void>; exportOverlay(): string; importOverlay(json: string): Promise<{ applied: number; issues: string[]; written?: { term: string; count: number }[] /* v1.4：本次实际写入的各学期及条数（含非当前学期）；空数组 = 什么都没写 */ }>;
    setTermStart(date: string | null): Promise<void>;
    exportIcs(opts?: { reminderMinutes?: number; onSkipped?: (session: Session) => void }): string;
  };
  grades: {
    rules(): GpaRuleInfo[]; effectiveRule(): GpaRuleId;
    compute(opts: { scheme: string; rule?: GpaRuleId; terms?: string[] }): GradeTotals;
    pointOf(g: Grade, rule: GpaRuleId): number | null;
    saveScheme(s: { name: string; base: BuiltinSchemeId | null; selected: string[] }): Promise<Scheme>; deleteScheme(id: string): Promise<void>;
    importFile(name: string, base64: string): Promise<{ count: number; notes: string[] }>; useSource(s: 'school' | 'import'): Promise<void>;
  };
  rooms: { setFavorite?(buildingId: string, favorite: boolean): Promise<void>; meta(): Promise<RoomMeta>; query(q: RoomQuery): Promise<Room[]>; search?(q: RoomSearch): Promise<RoomSearchResult>; day(date: string, buildingId: string): Promise<RoomDay[]>; };
  notices: {
    refresh(opts?: { more?: boolean }): Promise<{ hasMore: boolean /* 来源（OA 栏目）还有下一页：「加载更多」按它决定是否保留，不按条数是否增加猜 */ }>; search(q: string): NoticeItem[];
    detail(id: string): Promise<NoticeDetail>; image(id: string): Promise<{ mime: string; data: string }>;
    markRead(id: string): void;
    subscribe(keyword: string, sources?: NoticeSource[] | 'all', options?: { keywords?: string[]; depts?: string[]; channel?: NoticeChannel }): Promise<Subscription>; unsubscribe(id: string): Promise<void>;
    list?(query: NoticeQuery): Promise<NoticeItem[]>;
    catalog?(): { id: NoticeChannel; name: string; group: string }[];
    watch?(channel?: NoticeChannel): Promise<NoticeMatch[]>;
    matches?(since?: string): Promise<NoticeMatch[]>;
    dismissStorageReset?(): Promise<void>;
    channels(): { id: NoticeSource; name: string; group: string }[];
  };
  plan?: { courses(query?: PlanCourseQuery): PlanCourseView[] };
  academic: { recalculate(confirm: true): Promise<{ jobId: string }>; job(jobId: string): Promise<{ state: 'running' | 'done' | 'error'; progress?: number; message?: string }>; };
  campus: { links(): CampusLink[]; jump(id: string): Promise<{ url: string; viaVpn: boolean }>; };
  network: { check(): Promise<{ items: { name: string; ok: boolean; ms: number | null; detail: string }[] }>; setRoute(r: 'direct' | 'webvpn'): Promise<void>; };
  settings: { set<K extends keyof Prefs>(k: K, v: Prefs[K]): Promise<void>; };
  demo: { enter(): Promise<void>; exit(): Promise<void>; };
  update: { check(): Promise<AppState['update']>; };
  widgets: { publish(): Promise<void> };                  // 重新生成 WidgetSnapshot 并交给宿主（课表变化后核心会自动调用）
  mcp: { handle(message: unknown): Promise<unknown> };    // JSON-RPC 2.0（MCP stdio 由宿主转发）
  cli: { run(argv: string[], io: { out(s: string): void; err(s: string): void; prompt?(q: string, secret?: boolean): Promise<string> } & CliFileIo): Promise<number> };
}

export declare function createSuperJLU(host: HostBridge, opts?: { now?: () => Date; simulatorBase?: string /* 仅 debug：把学校主机映射到模拟器 */ }): SuperJLU;
