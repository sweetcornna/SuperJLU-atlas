# @superjlu/ui — 五端统一 Web UI

Preact + @preact/signals + esbuild。iOS / Android / macOS / Windows / Linux 五个原生宿主都加载同一份 `dist/`，
通过 `HostBridge`（`packages/core/src/host.ts`）与原生通信，通过 `SuperJLU`（`packages/core/src/api.ts`）拿数据。
运行时零依赖（只有 preact 与 signals 会被打进包）；开发依赖仅 preact、@preact/signals、esbuild、typescript、playwright。

设计规范见 `docs/rewrite/design-language.md`，原生桥协议见 `src/bridge/PROTOCOL.md`。

## 命令

| 命令 | 作用 |
|---|---|
| `npm run build` | 生产构建到 `dist/`（`#core` = FakeApp），打印 brotli 体积并按预算校验（首屏 ≤ 49 KB、总计 ≤ 145 KB，超标退出码 1；数值在 `scripts/build.mjs` 的 `BUDGET`） |
| `npm run build:real` | 同上，但 `#core` 指向真实核心 `packages/core/src/index.ts`（真实核心下总计约 253 KB，超出按 FakeApp 定的总计预算，会以退出码 1 报出；真实核心另按“启动必需 ≤ 100 KB”校验，见 `smoke:real`） |
| `npm run smoke:real` | 真实核心 + mock 宿主集成冒烟（Chromium + WebKit × iOS/Windows 外壳）：首帧、启动期零 http、零 CSP 违规/控制台错误/外部请求、空状态、懒加载页（含成绩/考试/学业）、演示数据出课块；另断言**发布构建**（`options({ core: 'real' })`，平台脚本用的那份）不含 mock 专用的 `?seed/now/latency` 分支；`-- --out=<目录>` 存截图 |
| `npm run dev` | esbuild watch + `http://127.0.0.1:5173/`（改完手动刷新；CSP 禁内联脚本，不注入热更新） |
| `npm test` | 单元测试 ×3 个时区（Asia/Shanghai、America/Los_Angeles、UTC）→ 生产构建（含预算）→ Playwright e2e |
| `npm run test:unit` / `test:e2e` | 只跑其中一段 |
| `npm run test:v1` | 在 v1 上复现 ui-B1 / ui-B9（需要 uv 与仓库 .venv；隔离 HOME、不碰钥匙串、只连回环） |
| `npm run perf` | 首帧（导航开始 → ui.ready）、tab 切换、翻周耗时（Chromium，桌面 / iPhone 尺寸 / 4× CPU 降速）；200 门成绩下首次进入成绩/考试/学业的最长主线程任务与含这三页的 tab 切换 |
| `npm run shots` | 最终截图到 `docs/rewrite/shots/final`（iPhone 15 / Pixel 8 / macOS / Windows × 浅/深 × 课表、课程详情、成绩、考试、学业、教室、通知、更多、登录，外加 2 张 200% 文字）与 v1 对照到 `docs/rewrite/shots/v1`；全部 WebP（cwebp，手机缩到 1.5 倍宽），每张 ≤ 80 KB，整个 `docs/rewrite/shots` 超过 3 MB 即失败。`--only=final` / `--only=v1` 只截一组；`--recompress-v1` 不重拍、只把 v1 里的 PNG 转成 WebP |
| `npm run typecheck` | `tsc` 严格类型检查（`src/`，`#core` = FakeApp） |
| `npm run typecheck:real` | 同上，`#core` 指向真实核心（合入后可用） |

首次跑 e2e 需要 `npx playwright install chromium webkit`（缺 Chromium 时自动回退本机 Chrome；缺 WebKit 时相关用例显示 skip）。

开发地址参数（只对浏览器里的 mock 宿主生效）：
`?platform=ios|android|macos|windows|linux|web-dev&scheme=light|dark&reduceMotion=1&safe=59,0,34,0&caps=haptics,widgets`
`&seed=student|demo|empty|loading|error|noterm&now=2026-10-27T10:20:00%2B08:00&latency=0`，再加 `#/schedule/week/5` 之类的深链。
浏览器里用 Alt+Backspace 模拟 Android 返回键。
`seed/now/latency` 与地址栏 hash 同步只在 packages/ui 自己的构建里有（define `__SJ_MOCK__`）；平台脚本调用 `options()` 得到的发布构建会剔除这段（`smoke:real` 有断言）。

FakeApp 场景开关（测试/截图用，页面加载前设 `globalThis.__SJ_FAKE__`，Playwright 用 `addInitScript`；e2e 里直接 `open(browser, url, { fake: {...} })`）：
`grades: 200`（合成长列表）· `academic: 'ok'|'unknown'|'fail'|'refresh-fail'`（重算任务结局）· `exams: 'none'` · `errors: { grades: 'session-expired', exams: 'offline', … }`（模块同步失败）· `persistence: 'error'|'pending'`（写盘状态）· `init: 'fail'`（`app.init()` 拒绝，看启动失败页）· `offline: true`（启动即离线）· `storageReset: 'key-missing'|'corrupt'`（宿主已重置无法解密的本机数据：FakeApp 以空数据启动，mock 宿主在 `ui.ready` 之后派发 `storageReset` 事件，FakeApp 与核心一样置 `AppState.storageReset`）。
e2e 的 `open()` 还支持 `clock: '2026-11-03T08:30:00+08:00'`（Playwright 假时钟，配合 `now: ''`，用 `page.clock.runFor()` 推进分钟刷新）。`SJ_CHROMIUM_CHANNEL=chrome npm test` 用本机 Google Chrome 跑（复现 CI 上没装 Playwright 内核时的情况）。

## 目录约定

```
src/
  main.tsx            启动：识别宿主 → info → 平台属性 → 核心 init（不联网）→ 首帧 → ui.ready
  index.html          模板；构建时内联图标 sprite；meta CSP
  types.ts            从 core 的 api.ts / host.ts 重新导出类型（契约冻结，UI 不自定义同名类型）
  tokens.ts           从 packages/design/generated/tokens.ts 重新导出
  app/                外壳与全局状态：Shell、tabs 注册表、router（纯函数）、nav（signals）、overlay、toast、theme、keys、context、time
  bridge/             HostBridge 适配：webkit / android / webview2 / mock + rpc（信封、超时、事件）；PROTOCOL.md
  components/         通用组件（无业务）；index.ts 是唯一出口
  fake/               FakeApp：api.ts 的完整内存实现 + 一学期演示数据
  pages/<tab>/        每个 tab 一个目录；index.tsx 默认导出根页面，可导出 routes 子页
  app/ask.ts          搜索的解析与匹配（纯函数，不联网）；界面在 pages/ask（⌘/Ctrl+K、底栏圆钮，按需加载）
  pages/_shared/      页面间共享的小件（占位页等）
  platform/           系统级部件按平台分开：ios / android / macos 的 css + ts，启动时只载入当前平台那一份
  styles/             base（重置/字阶/图标）、components、shell
scripts/              build / dev / serve（测试用静态服务）/ test / perf / smoke-real / shots / shots-pages-a / v1-server
test/unit/*.test.ts   node --test（类型剥离）；纯逻辑、性质测试与模糊测试（mulberry32 种子）
test/e2e/*.test.mjs   Playwright（Chromium 为主，SafeHtml 与冒烟另跑 WebKit）
test/v1/              v1 对照复现（不在默认 npm test 里）
```

规则：

- 页面只从 `app/context.ts` 取依赖（`ctx.host`、`ctx.app`、`state`、`platform`、`clock`…），不直接 import 适配器或 FakeApp。
- `state` 是核心 `Store<AppState>` 的镜像 signal；核心按不可变方式更新，页面读 `state.value.xxx` 即按切片订阅。需要派生数据时用 `sel(s => …)`（computed）。
- 所有时间按 Asia/Shanghai 计算（`app/time.ts`），不要用 `Date#getHours` 这类本地时区方法。
- 只用对象 style（Preact 走 CSSOM，不受 CSP 限制）；不要往 innerHTML 里拼 `style="…"`、不要 `eval`/`new Function`、不要内联脚本。远端 HTML 一律用 `<SafeHtml>`。
- 颜色、间距、字号只用 tokens 变量；不写裸 hex。
- 用色两条规则：黑（`--accent-fill`）= 可操作 / 已选；蓝（`--now-line`、`--accent`）= 此刻 / 未读 / 链接。课程色一律用 `courseVars(colorOf(slots, 课名))`，不自己取色。
- 数据列表平铺（细线分行，不套 `Card`）；`ListGroup` 只用于设置类分组。彩色大块只有 `.moment` 一种，平涂课程色，不用渐变。

## 组件用法

```tsx
import { Button, IconButton, Card, ListGroup, ListRow, Segmented, Switch, TextField, SearchField,
  EmptyState, Skeleton, Banner, Badge, Progress, Spinner, PageHeader,
  openSheet, confirmDialog, openMenu } from '../../components/index.ts';
import { SafeHtml } from '../../components/SafeHtml.tsx'; // 不经出口：经出口会把它拉进首屏共享块
import { toast } from '../../app/toast.ts';

<PageHeader title="成绩" subtitle="2026-2027 学年第一学期" actions={<IconButton icon="sync" label="同步成绩" onClick={sync} />} />
<Button variant="primary" icon="plus" loading={busy} onClick={add}>添加</Button>   // primary / secondary / ghost / danger / plain
<ListGroup header="外观" footer="跟随系统时自动切换。">
  <ListRow icon="moon" title="深色模式" trailing={<Switch label="深色模式" checked={on} onChange={set} />} />
  <ListRow icon="info" title="关于" chevron onClick={() => push({ name: 'about' })} />
</ListGroup>
<Segmented label="绩点规则" value={rule} onChange={setRule} options={[{ value: 'a', label: '四分制' }, { value: 'b', label: '五分制' }]} />
<TextField label="课程名" value={v} onInput={setV} error={err} required />
<EmptyState icon="grades" title="还没有成绩" actions={<Button variant="primary">同步</Button>}>登录后自动同步。</EmptyState>
<Banner kind="error" title="同步失败" action={{ label: '重试', run: retry }}>{e.message}</Banner>

const { close, result } = openSheet({ title: '课程详情', content: close => <Detail onDone={close} /> }); // 移动端底部 sheet，桌面居中对话框
if (await confirmDialog({ title: '删除？', confirm: '删除', danger: true })) { … }
const v = await openMenu(anchorEl, [{ value: 'a', label: '导出', icon: 'download' }]);       // 贴着 anchorEl 展开；宿主有 native-menu 时是系统菜单
toast('已保存', { kind: 'ok', action: { label: '撤销', run: undo } });
// 同一时间只显示一条：新提示替换当前那条（带操作的不被顶掉，新提示排队）；同一流程用 key 原位更新，不叠加
const id = toast('登录成功，正在同步…', { key: 'login' }); toast('同步完成', { key: 'login', kind: 'ok' }); // 或 { replace: id }

<SafeHtml html={detail.html} images={detail.images} loadImage={id => ctx.app.notices.image(id)} onLink={u => ctx.host.open.url(u)} />
```

浮层自带：焦点困在内部、背景 inert、Esc/返回键关闭、关闭后焦点归还、触屏下拉关闭、减少动态时无动画。

## 如何加一个页面

1. 改 `src/pages/<tab>/index.tsx`（tab id 固定：schedule / grades / exams / academic / rooms / notices / more）：

   ```tsx
   import type { PageProps } from '../../app/tabs.tsx';
   export default function GradesPage({ active }: PageProps) { … }          // active=false 时 DOM 保留但应暂停计时器
   export const routes = { detail: GradeDetail };                          // 可选：push({ name: 'detail', params: { id } }) 打开
   ```
2. 不用改注册表：`app/tabs.tsx` 已对每个 tab 做了 `import()` 懒加载（课表是唯一静态打进首屏的页面）。新增 tab id 才需要改 `TABS` 与 `app/router.ts` 的 `TAB_IDS`，并同步 PROTOCOL.md。
3. 页面快捷键：`useEffect(() => registerKeys('grades', e => { … return true; }), [])`（只在该 tab 可见且无浮层、焦点不在输入框时触发）。
4. 深链（现有：`schedule/week/<n>`、`schedule/today`、`schedule/day/<日期>`、`grades/find?q=`、`rooms/day/<楼>?d=`、`rooms/find/<日期>/<起>-<止>`、`more/<子页>`）：`superjlu://grades/term/2026-2027-1` → `intent.value = { tab: 'grades', path: ['term', '2026-2027-1'], query }`。页面在渲染时读 `intent.value`（这样才会订阅），在 effect 里消费后置 `null`。
5. 样式按页懒加载：把页面样式写在 `src/pages/<名>/<名>.css`，**不要在 JS 里 import 它**（import 了就进首屏）。构建会自动发现这类文件，单独输出 `dist/pages/<名>.css`
   （课表除外——它是首屏页面，样式在 `main.css` 里；`_` 开头的共享目录除外）。tab 页由 `app/tabs.tsx` 的 `loadTab` 与页面块并行插入 `<link>`，加载完才渲染，不闪无样式内容；
   非 tab 的页面/浮层（如登录）自己 `await loadPageCss('<名>')`。首屏现为 48.7 KB / 49 KB brotli，`npm test` 的构建步骤会在超标时失败。
6. e2e：在 `test/e2e/` 加用例，用 `helpers.mjs` 的 `open()`（自带 CSP 违规、外部请求、控制台错误收集；`fake` / `clock` 选项见上）。
7. 渲染约定：外壳每次切 tab 都会重渲染所有访问过的页面。页面默认导出写成 `export default function XPage() { return useMemo(() => <Body />, []); }`，
   返回同一个 vnode 让 Preact 跳过，`Body` 只随自己读的 signal 更新（成绩/考试/学业页都是这样，tab 切换因此不随页面数据量变慢）。长列表分批渲染（见成绩页 `GradeList`）。
8. 同步状态横幅：`pages/_shared/SyncBanner.tsx` 的 `<SyncBanner errors={[sync.grades.error]} what="成绩" hasData retry={…} />` 统一处理登录过期（带「重新登录」）、需要 VPN、离线、其他失败。

## 真实核心与 FakeApp 的切换

- 代码里只写 `import('#core')`（`main.tsx` 一处）。`#core` 是构建期别名：
  - 默认 / `--core=fake`：`src/fake/index.ts` 的 `createSuperJLU(host, { now, seed, latency })`，纯内存，不联网；
  - `--core=real`（`npm run build:real`）：`packages/core/src/index.ts` 的 `createSuperJLU(host)`。
- 类型检查时 `#core` 指向 FakeApp（`tsconfig.json` paths 与 `src/env.d.ts`），两者签名都满足 `api.ts` 的 `createSuperJLU`。
- 核心块是独立 chunk（与宿主握手并行下载），体积报告里单列“核心块”。
- FakeApp 的种子：`student`（默认，第 8 周有调课/停课/自加课）、`demo`、`empty`、`loading`（启动即同步）、`error`（会话过期）、`noterm`（缺开学日期）。登录流程会模拟：密码 `wrong` → 密码错误；账号 `offline` / `vpn` → 网络错误 / 需要 VPN；账号含 `captcha` → 第一次发码要求重试；验证码 `000000` 或非 6 位 → 错误；其他 6 位数字 → 成功并自动同步。

## 平台差异怎么表达

- 宿主 `AppInfo.platform` → `<html data-platform="ios|android|macos|windows|linux|web-dev">`，派生 `data-form="mobile|desktop"`；`reduceMotion` → `data-reduce-motion`；安全区 → `--host-safe-*`（CSS 再与 `env(safe-area-inset-*)` 取最大）。
- **系统级部件的样式按平台分开**：`src/platform/<端>.css`，由同名 `.ts` 在启动时载入（iOS / macOS = Apple 规范，Android = Material 3，Windows = Fluent，Linux = GNOME），只下载本平台那一份，规则都在 `html[data-platform=<端>]` 下、只用 tokens 变量。配色与内容排版是五端共用的品牌层，不在这里改；组件不按平台分叉。
- **结构差异用 signals**：`navMode`（tabs / sidebar；桌面宿主恒为 sidebar）、`sidebarCompact`、`isMobile`、`hasCap('haptics' | 'file-save' | …)`。
- **交互差异在外壳**：返回键顺序（浮层 → 出栈 → 回课表 → `back.handled(false)`）、iOS 边缘右滑、桌面快捷键（⌘/Ctrl）、原生菜单命令（`{type:'command', name:'sync'|'settings'|'open-tab:<id>'}`）。
- 触感：`haptic('selection')`，宿主没声明 `haptics` 能力时自动忽略。

## 性能约定

- 首屏只含外壳 + 课表；其余页面懒加载；访问过的 tab 保留 DOM，只切 `hidden`（e2e 实测切换主线程耗时约 1–2 ms）。
- 首帧不等网络：`app.init()` 只读本机存储；`ui.ready()` 在首帧绘制后调用。
- 启动失败（宿主握手 / 核心块 / `app.init()` / 首帧任一步）：`app/bootError.ts` 画出错误页（重新启动、导出诊断信息、重置本地数据需二次确认），画完后调 `ui.failed(阶段, 原因)` 让原生撤下启动遮罩（PROTOCOL.md §5）。
- 写盘失败（`AppState.persistence.state === 'error'`）时外壳顶部挂一枚不挡操作的「修改未保存 · 正在重试」提示（`.save-pill`，`role=status`；原因与「请先不要清除应用数据」在它的无障碍详情里，各页不再另挂横幅）。
- 契约 v1.3 `storageReset`（宿主发现本机数据无法解密、已重置）：核心置 `AppState.storageReset`，`main.tsx` 据此调 `app/storageReset.ts` 显示一次性错误提示「本机数据无法解密，已重置，请重新登录」（带「重新登录」，15 秒，同一次运行只提示一次），显示满 15 秒或点了「重新登录」后调 `notices.dismissStorageReset()`。宿主事件必须在 `bridge/rpc.ts` 的 `isHostEvent` 名单里，否则会被丢弃（核心也收不到）。
- 成绩页 200 门：进入时先画汇总卡，列表每帧补 12 行；4× CPU 降速下首次进入最长主线程任务约 17 ms（`npm run perf`）。排序不要用 `localeCompare`（首次调用初始化 ICU，4× 降速下约 20 ms）。
- 没有轮询：时钟按整分钟对齐刷新，回前台（`resume` 事件）时立刻刷新。
