// HostBridge —— 核心与各端原生外壳之间唯一的接口（v1，冻结；改动须主 Agent 批准并同步五端）。
// 版本：v1.1 maxBytes/decodeGray 掩码；v1.2 notify.schedule 覆盖回报、termBoundary；v1.3 store-cas、storeChanged、storageReset、WidgetSnapshot.coveredThrough、store.clearAll；v1.4 HostError 'conflict'、AppInfo.textScale、widget.publish / notify.schedule 的来源修订 basis；v1.5 系统标签栏 / 菜单 / 侧栏；v1.6 'predictive-back'（ui.setBack、backProgress）、AppInfo.tones（均为可选增量）。
// 传输：WebView 内为异步消息 {id, op, args} -> {id, ok, result | error}；无界面宿主（JavaScriptCore / 隐藏 WebView2）
// 直接注入同名全局。二进制一律 base64。所有方法可能抛 HostError。
// 安全约束（原生侧强制，不信任 JS）：
//  - http.request 只放行 HOST_ALLOWLIST（见 allowlist.ts，由核心生成、构建时写入原生代码）；禁用原生 Cookie 存储、缓存与自动重定向。
//  - store.* 的数据由原生用 AES-256-GCM 加密落盘，主密钥只在系统钥匙串/Keystore，永不进入 JS。
//  - 远端 HTML（通知正文）只在沙箱 iframe 中渲染（UI 负责），主文档 CSP: default-src 'self'; script-src 'self'; 无 eval。

export type Platform = 'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'wechat' | 'web-dev' | 'headless';

export interface HostError { code: 'denied' | 'not_found' | 'timeout' | 'network' | 'tls' | 'cancelled' | 'unsupported' | 'io' | 'crypto' | 'internal' | 'conflict' /* v1.4：basis 过期 */; message: string; }

export interface HttpRequest {
  method: 'GET' | 'POST' | 'HEAD';
  url: string;                       // 绝对 URL；原生校验 host 在白名单
  headers: [string, string][];       // 原样发送；原生不得追加 Cookie
  body?: string | null;              // base64
  timeoutMs: number;                 // 整体超时
  tlsFallback?: boolean;             // 允许原生走系统 TLS 栈的兼容路径（如 WinHTTP/HttpsURLConnection），默认 true
  maxBytes?: number;                 // v1.1：宿主读取时限制解压后的响应字节数，超出以 {code:'io'} 失败；缺省 24 MiB
}
export interface HttpResponse {
  status: number;
  headers: [string, string][];       // 保留重复头（多个 Set-Cookie）与同名头的原始相对顺序；异名头顺序由宿主网络栈决定；名字小写
  body: string;                      // base64
  url: string;                       // 实际请求的 URL（不跟随重定向，等于请求 URL）
  timing?: { dnsMs?: number; connectMs?: number; tlsMs?: number; ttfbMs?: number; totalMs: number; reused?: boolean };
}

export interface AppInfo {
  platform: Platform; osVersion: string; appVersion: string; build: string;
  locale: string; colorScheme: 'light' | 'dark'; reduceMotion: boolean;
  safeArea: { top: number; right: number; bottom: number; left: number };
  capabilities: Capability[];        // 该宿主实际支持的能力，UI 据此显隐功能
  debug: boolean;
  textScale?: number;                // v1.4：系统字号倍率（1 = 默认；iOS UIFontMetrics、Android fontScale 且 WebView textZoom 固定 100、Windows TextScaleFactor、GTK text-scaling-factor）；UI 夹到 [0.8, 3]，缺省按 1，回到前台时重读 info()
  tones?: [string, string, string, string, string]; // v1.6：Android 12+ 的壁纸配色 #rrggbb：浅色容器、浅色选中、深色容器、深色分组、深色选中；换壁纸后宿主重建页面
}
export type Capability = 'widgets' | 'tray' | 'notifications' | 'schedule-notifications' | 'file-save' | 'file-pick'
  | 'share' | 'haptics' | 'background-sync' | 'legacy-import' | 'menu-bar' | 'browser-picker' | 'biometric'
  // v1.5：系统标签栏（ui.setTabBar）；系统菜单与提醒框（ui.menu / ui.confirm）；macOS 隐藏标题栏 + 侧栏系统材质（页面侧栏透明，ui.dragWindow 可用）
  | 'native-tabbar' | 'native-menu' | 'native-sidebar'
  | 'predictive-back'                  // v1.6：返回手势可预览（ui.setBack + backProgress）
  | 'store-cas';                       // v1.3：实现了 store.getVersioned / compareAndSet（多进程一致性）

export interface NotificationSpec {
  id: string; at: string /* ISO 本地时间 */; title: string; body: string; threadId?: string; deepLink?: string;
  // v1.4：过了这个时间（ISO 本地时间）就不再投递。上课提醒 = 下课时间——电脑休眠唤醒、系统推迟闹钟后不补发已经上完的课；
  // 在 at 与 expiresAt 之间迟到的投递照常发出（正文本身写的是开课时刻与地点）。能设过期时间的系统接口（Windows ScheduledToast.ExpirationTime 等）照此设置。缺省 = 不过期。
  expiresAt?: string;
}

export interface WidgetSnapshot {
  v: 2;                              // 版本；原生侧必须校验
  generatedAt: string;               // ISO
  timezone: 'Asia/Shanghai';
  termStart: string | null;          // 第 1 周周一 YYYY-MM-DD
  termBoundary?: string | null;      // v1.2：本学期结束后的第一天 YYYY-MM-DD，供宿主预约跨学期刷新
  coveredThrough?: string | null;    // v1.3：sessions 实际覆盖到的最后一天 YYYY-MM-DD（上海时间，含当天）；晚于它宿主应提示"打开 SuperJLU 更新课表"，不能显示"今天没有课"。null 或缺省 = 从今天起没有已确认的覆盖（同样提示更新，绝不能当作"无限期"）
  // 剩余学期（至 termBoundary）的课程实例（已合并调课与个人修改），按开始时间排序；原生只做筛选与排版，不做业务计算
  sessions: { start: string; end: string; title: string; place: string; teacher?: string; periods: [number, number]; color: string; week: number }[];
  exams: { start: string; end: string; title: string; place: string }[];
  theme: { light: Record<string, string>; dark: Record<string, string> };   // 来自 design tokens
  strings: Record<string, string>;   // 小组件文案（UI 提供）
}

export type HostEvent =
  | { type: 'resume' } | { type: 'pause' }
  | { type: 'network'; online: boolean; kind?: 'wifi' | 'cellular' | 'ethernet' | 'other' }
  | { type: 'colorScheme'; value: 'light' | 'dark' }
  | { type: 'deepLink'; url: string }          // superjlu://tab/schedule 等
  | { type: 'command'; name: string }          // 菜单栏/托盘/快捷键命令：sync, open-tab:<id>, quit-confirm …
  | { type: 'backProgress'; progress: number | null; edge?: 'left' | 'right' } // v1.6：返回手势进行中（0–1，先于 back）；null = 取消。只有声明 'predictive-back' 的宿主会发
  | { type: 'back' }                           // Android 返回键；UI 返回 true 表示已处理（host.back.handled）
  | { type: 'storeChanged'; names: string[] }  // v1.3 可选：其他进程/实例提交了这些 store 记录（桌面文件监视、同进程多 WebView、命名管道通知等）；核心据此重读
  | { type: 'storageReset'; reason: 'key-missing' | 'corrupt' }; // v1.3 可选：宿主发现主密钥缺失（换机/恢复备份）或密文损坏，已隔离旧密文并以空状态启动；UI 提示重新登录

export interface HostBridge {
  info(): Promise<AppInfo>;
  http: { request(req: HttpRequest): Promise<HttpResponse> };
  store: {                                     // 加密 KV；name 仅 [a-z0-9_-]{1,64}
    get(name: string): Promise<unknown | null>;
    set(name: string, value: unknown): Promise<void>;
    delete(name: string): Promise<void>;
    list(): Promise<string[]>;
    // v1.3 可选（声明能力 'store-cas' 时必须实现）：多进程/多实例一致性（桌面 GUI 与 CLI/MCP、Android 多窗口、iOS App 与扩展）。
    // 修订号由宿主按 name 维护：与密文在同一次原子提交中持久化；记录不存在为 0；set/delete/compareAndSet 成功都使之 +1（单调，不回退）。v1.3 补充：存储重置（隔离）后修订号也绝不重复——重置前取得的任何修订号在重置后都必须使 compareAndSet 失败（例如按档案代次编码：重置后不存在的记录返回当前代次的起始修订号，严格大于重置前任何值）。
    getVersioned?(name: string): Promise<{ value: unknown | null; rev: number }>;
    // 在跨进程互斥内（文件锁 / NSFileCoordinator / 命名互斥体）比较当前修订号：相等才写入并返回新修订号；不等返回 null 且不写。
    compareAndSet?(name: string, expectedRev: number, value: unknown): Promise<number | null>;
    // v1.3 可选：整档清理（用户在启动失败页/设置里"确认重置"）。在跨进程互斥内：递增档案代次、清空全部活动记录、删除隔离归档与原生快照/提醒缓存、清除待送重置标记；
    // 不删除包装密钥别名（S2）。活动档案为空时也必须执行。成功后其他实例收到 storeChanged。未实现时前端退回逐键 delete。
    clearAll?(): Promise<void>;
  };
  prefs: {                                     // 非敏感、同步读取需求低的偏好（明文），如主题；name 同上
    get(name: string): Promise<unknown | null>;
    set(name: string, value: unknown): Promise<void>;
  };
  legacy?: {                                   // 仅桌面：读取 v1 数据目录 ~/.config/jlu-toolkit（或 XDG_CONFIG_HOME）只读
    list(): Promise<string[]>;                 // 相对路径
    read(path: string): Promise<string | null>;// base64；.enc 文件由原生用旧主密钥(jlu-toolkit/storage-key)按 JLUT1 解密后返回明文
  };
  // v1.1：opts.mask='rgb-lt-50' 时三个原始颜色通道都 < 50 的像素输出 0、其余 255（与 v1 验证码掩码一致）；缺省输出灰度
  image: { decodeGray(jpegOrPng: string, opts?: { mask?: 'rgb-lt-50' }): Promise<{ width: number; height: number; pixels: string /* base64 8-bit, row-major */ }> };
  open: { url(url: string, opts?: { preferInApp?: boolean }): Promise<void> };
  file: {
    save(f: { name: string; mime: string; data: string }): Promise<'saved' | 'shared' | 'cancelled'>;
    pick?(opts: { accept: string[]; maxBytes: number }): Promise<{ name: string; data: string } | null>;
  };
  clipboard: { write(text: string, opts?: { sensitive?: boolean; expireSeconds?: number }): Promise<void>; read?(): Promise<string>; clear(): Promise<void> };
  notify: {
    permission(request?: boolean): Promise<'granted' | 'denied' | 'default'>;
    // 整体替换语义：取消旧的、登记新的（iOS 上限 64 条，原生保存完整计划并在前台/后台刷新时续排）
    // v1.4（S16）：list 可能含「已到点、未过期」的条目（at ≤ 现在 < expiresAt）。宿主对这类条目：只有本机仍持有同 id、尚未投递的待发条目时才保留并按 S15 投递；
    // 本机没有（已投递过或从未登记）就忽略——绝不新登记、绝不重复投递。at > 现在的条目照旧整体替换；不在 list 里的旧条目照旧取消（关提醒、停课、删课）。
    // 目的：唤醒、冷启动、改课触发的重新发布不会冲掉被系统延后、尚未送达的提醒。判断"仍持有"要看持久化的待发计划，不能只看内存（冷启动时新计划可能先于恢复到达）。
    // v1.2：可返回实际登记覆盖情况（coveredThrough 为已登记的最晚提醒时间，ISO 本地时间）；旧宿主返回 void
    schedule(list: NotificationSpec[], basis?: number): Promise<void | { coveredThrough: string | null; scheduled: number; remaining: number }>;
    show(n: Omit<NotificationSpec, 'at'>): Promise<void>;
  };
  widget: { publish(s: WidgetSnapshot, basis?: number): Promise<void> };  // 也供托盘/菜单栏/锁屏常驻通知使用
  // v1.4 来源修订 basis（S8）：宿主声明 'store-cas' 时核心总会传。basis 是宿主自己的修订号——即 store.getVersioned('core_state') 返回的 rev
  //  （不是档案 JSON 内部的 rev 字段），表示这份快照 / 提醒计划由该修订的档案算出。
  //  - 宿主在与 store 写入同一把跨进程锁内核对：core_state 当前修订号 ≠ basis → 不落盘、不登记，回 {code:'conflict'}；
  //    相等 → 在锁内持久化快照 / 提醒计划（连同 basis）。store.clearAll、隔离、忘记账号都会改变修订号，因此重置后才到达的旧发布一律被拒。
  //  - 已持久化的快照 / 计划在之后的无关写入下继续有效，直到被更新的发布替换；宿主不得仅因"持久化的 basis ≠ 当前修订号"就在启动或 storeChanged 时清空
  //    （那会让小组件变空白）。只有档案代次变化（clearAll / 隔离 / 忘记账号）才清除。
  //  - 系统层登记（UNUserNotificationCenter / AlarmManager / 计划 toast / 门户通知）由已持久化的计划驱动：登记完成后在锁内复核持久计划仍是本次 basis，
  //    否则撤销本次登记、按当前持久计划重放；进程启动与收到 storeChanged 时也按持久计划对账（进程中途退出也不会留下已清除的课程）。
  //  - 核心把 'conflict' 当作"重读档案、重算、重发"，从不作为发布失败显示给用户。basis 缺省（旧核心、无 store-cas 的宿主）按 v1.3 行为处理。
  ui: {
    setChrome(c: { colorScheme: 'light' | 'dark'; background: string; statusBar?: 'light' | 'dark' }): Promise<void>;
    haptic?(kind: 'light' | 'medium' | 'success' | 'warning' | 'error' | 'selection'): Promise<void>;
    setBadge?(n: number): Promise<void>;
    ready(): Promise<void>;                    // 首屏内容可见时调用：原生据此撤掉启动遮罩并打启动耗时点
    // v1.5：以下几个只在声明了对应能力时调用；没有能力或调用失败时 UI 用自己画的版本
    // 系统标签栏：点选发 {command:'open-tab:<id>'}，搜索钮发 {command:'search'}。返回 inset = 标签栏上缘到屏幕底边的高度（含安全区），UI 据此给内容让位
    setTabBar?(s: { items: { id: string; label: string; badge?: boolean }[]; active: string; hidden: boolean }): Promise<{ inset: number }>;
    // 系统菜单：anchor 是触发按钮在页面里的矩形（CSS px）。返回选中项的下标，没选返回 null
    menu?(m: { anchor: { x: number; y: number; width: number; height: number }; label: string; items: { label: string; icon?: string; hint?: string; checked?: boolean; danger?: boolean; disabled?: boolean }[] }): Promise<number | null>;
    setBack?(canGoBack: boolean): Promise<void>;     // v1.6：页面现在能不能处理返回；不能时宿主撤掉返回回调，让系统播放"回到桌面"的预览
    dragWindow?(kind: 'move' | 'zoom'): Promise<void>; // 页面顶部空白处按下 / 双击
    confirm?(c: { title: string; message?: string; confirm: string; cancel: string; danger?: boolean }): Promise<boolean>;
    failed?(code: string, reason?: string): Promise<void>; // v1.3：启动失败页已绘制（核心 init 拒绝等）；原生撤遮罩并记录，不要再等 ready
  };
  on(listener: (e: HostEvent) => void): () => void;
  back?: { handled(v: boolean): void };
}
