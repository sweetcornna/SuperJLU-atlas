# @superjlu/ui — 五端统一 Web UI

Preact + @preact/signals + esbuild。iOS / Android / macOS / Windows / Linux 五个原生宿主都加载同一份 `dist/`，
通过 `HostBridge`（`packages/core/src/host.ts`）与原生通信，通过 `SuperJLU`（`packages/core/src/api.ts`）拿数据。
运行时零依赖（只有 preact 与 signals 会被打进包）；开发依赖仅 preact、@preact/signals、esbuild、typescript、playwright。

设计规范见 `docs/rewrite/design-language.md`，原生桥协议见 `src/bridge/PROTOCOL.md`。

## 命令

| 命令 | 作用 |
|---|---|
| `npm run build` | 生产构建到 `dist/`（`#core` = FakeApp），打印 brotli 体积并按预算校验（首屏 ≤ 45 KB、总计 ≤ 120 KB，超标退出码 1） |
| `npm run build:real` | 同上，但 `#core` 指向真实核心 `packages/core/src/index.ts`（合入 rewrite/v2 之后可用；当前真实核心块 104.6 KB brotli，总计 148.9 KB 超出 120 KB 预算，会以退出码 1 报出） |
| `npm run smoke:real` | 真实核心 + mock 宿主集成冒烟（Chromium + WebKit × iOS/Windows 外壳）：首帧、启动期零 http、零 CSP 违规/控制台错误/外部请求、空状态、懒加载页、演示数据出课块；`-- --out=<目录>` 存截图 |
| `npm run dev` | esbuild watch + `http://127.0.0.1:5173/`（改完手动刷新；CSP 禁内联脚本，不注入热更新） |
| `npm test` | 单元测试 ×3 个时区（Asia/Shanghai、America/Los_Angeles、UTC）→ 生产构建（含预算）→ Playwright e2e |
| `npm run test:unit` / `test:e2e` | 只跑其中一段 |
| `npm run test:v1` | 在 v1 上复现 ui-B1 / ui-B9（需要 uv 与仓库 .venv；隔离 HOME、不碰钥匙串、只连回环） |
| `npm run perf` | 首帧（导航开始 → ui.ready）、tab 切换、翻周耗时（Chromium，桌面 / iPhone 尺寸 / 4× CPU 降速） |
| `npm run shots` | 截图到 `docs/rewrite/shots/fe1`（新）与 `docs/rewrite/shots/v1`（旧）；`--only=fe1` 只截新 UI |
| `npm run typecheck` | `tsc` 严格类型检查（`src/`，`#core` = FakeApp） |
| `npm run typecheck:real` | 同上，`#core` 指向真实核心（合入后可用） |

首次跑 e2e 需要 `npx playwright install chromium webkit`（缺 Chromium 时自动回退本机 Chrome；缺 WebKit 时相关用例显示 skip）。

开发地址参数（只对浏览器里的 mock 宿主生效）：
`?platform=ios|android|macos|windows|linux|web-dev&scheme=light|dark&reduceMotion=1&safe=59,0,34,0&caps=haptics,widgets`
`&seed=student|demo|empty|loading|error|noterm&now=2026-10-27T10:20:00%2B08:00&latency=0`，再加 `#/schedule/week/5` 之类的深链。
浏览器里用 Alt+Backspace 模拟 Android 返回键。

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
  pages/_shared/      页面间共享的小件（占位页等）
  styles/             base（重置/字阶/图标）、components、shell
scripts/              build / dev / serve（测试用静态服务）/ test / shots / v1-server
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
const v = await openMenu(anchorEl, [{ value: 'a', label: '导出', icon: 'download' }]);       // 触屏上是 action sheet
toast('已保存', { kind: 'ok', action: { label: '撤销', run: undo } });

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
4. 深链：`superjlu://grades/term/2026-2027-1` → `intent.value = { tab: 'grades', path: ['term', '2026-2027-1'], query }`。页面在渲染时读 `intent.value`（这样才会订阅），在 effect 里消费后置 `null`。
5. 样式：优先复用组件类，页面专属样式尽量少。目前的做法是放 `pages/<tab>/<tab>.css` 并在 `main.tsx` import——**这会进首屏**（esbuild 不会为懒加载块自动注入 CSS）。首屏现为 40.6 KB / 45 KB brotli（其中 CSS 8.7 KB），**余量约 4.4 KB**，`npm test` 的构建步骤会在超标时失败。若某页样式超过约 1 KB brotli，改为按页单独输出 CSS 并由 `app/tabs.tsx` 的 `loadTab` 插入 `<link>`（同源，CSP 允许；尚未实现）。
6. e2e：在 `test/e2e/` 加用例，用 `helpers.mjs` 的 `open()`（自带 CSP 违规、外部请求、控制台错误收集）。

## 真实核心与 FakeApp 的切换

- 代码里只写 `import('#core')`（`main.tsx` 一处）。`#core` 是构建期别名：
  - 默认 / `--core=fake`：`src/fake/index.ts` 的 `createSuperJLU(host, { now, seed, latency })`，纯内存，不联网；
  - `--core=real`（`npm run build:real`）：`packages/core/src/index.ts` 的 `createSuperJLU(host)`。
- 类型检查时 `#core` 指向 FakeApp（`tsconfig.json` paths 与 `src/env.d.ts`），两者签名都满足 `api.ts` 的 `createSuperJLU`。
- 核心块是独立 chunk（与宿主握手并行下载），体积报告里单列“核心块”。
- FakeApp 的种子：`student`（默认，第 8 周有调课/停课/自加课）、`demo`、`empty`、`loading`（启动即同步）、`error`（会话过期）、`noterm`（缺开学日期）。登录流程会模拟：密码 `wrong` → 密码错误；账号 `offline` / `vpn` → 网络错误 / 需要 VPN；账号含 `captcha` → 第一次发码要求重试；验证码 `000000` 或非 6 位 → 错误；其他 6 位数字 → 成功并自动同步。

## 平台差异怎么表达

- 宿主 `AppInfo.platform` → `<html data-platform="ios|android|macos|windows|linux|web-dev">`，派生 `data-form="mobile|desktop"`；`reduceMotion` → `data-reduce-motion`；安全区 → `--host-safe-*`（CSS 再与 `env(safe-area-inset-*)` 取最大）。
- **观感差异只写 CSS**：`html[data-platform=android] .btn{border-radius:var(--r-pill)}` 这类选择器。组件不按平台分叉。
- **结构差异用 signals**：`navMode`（tabs / sidebar；桌面宿主恒为 sidebar）、`sidebarCompact`、`isMobile`、`hasCap('haptics' | 'file-save' | …)`。
- **交互差异在外壳**：返回键顺序（浮层 → 出栈 → 回课表 → `back.handled(false)`）、iOS 边缘右滑、桌面快捷键（⌘/Ctrl）、原生菜单命令（`{type:'command', name:'sync'|'settings'|'open-tab:<id>'}`）。
- 触感：`haptic('selection')`，宿主没声明 `haptics` 能力时自动忽略。

## 性能约定

- 首屏只含外壳 + 课表；其余页面懒加载；访问过的 tab 保留 DOM，只切 `hidden`（e2e 实测切换主线程耗时约 1–2 ms）。
- 首帧不等网络：`app.init()` 只读本机存储；`ui.ready()` 在首帧绘制后调用。
- 没有轮询：时钟按整分钟对齐刷新，回前台（`resume` 事件）时立刻刷新。
