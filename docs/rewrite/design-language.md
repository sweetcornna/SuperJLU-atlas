# SuperJLU 设计语言（Atlas 重写版）

> 适用范围：五端统一 Web UI（`packages/ui`）与各原生宿主的原生部件（小组件、托盘/菜单栏、通知、启动遮罩）。
> 唯一来源：`packages/design/tokens.json`。本文的数值都由它生成；改数值只改 tokens.json，再跑 `npm run gen -w packages/design`。
> 截图：`docs/rewrite/shots/final/`（新）与 `docs/rewrite/shots/v1/`（旧，对照）。

## 1. 原则

1. **纸面质感与克制层次。** 暖色中性底（米白纸 / 深炭灰）、单一陶土橙强调色、系统字体与细线为基调；卡片采用极淡双层暖影（环境影 + 接触影）配 1px 半透明描边（深色模式以亮一级表面 + 顶部微光内描边替代重影），底栏、吸顶页头与桌面侧边栏使用毛玻璃材质（不支持时退回实色）。
2. **一个强调色与克制的主视觉。** 陶土橙只表示“当前 / 可操作 / 今天”。每屏至多一个实心主按钮，至多一张带强调色极淡渐变底的主视觉 Hero 卡（课表正在上、成绩绩点摘要、学业学分进度环、考试最近一场倒计时）。课程色是信息色，不是强调色。
3. **内容先于界面。** 课表格子、成绩数字是主角；导航和工具栏退到边缘，桌面端侧边栏比内容区更暗一级。
4. **同一品牌，各端原生。** 五端共用的只有品牌：暖色中性底、陶土橙强调色、课程色板、图标和信息结构。字体、标题字重、控件形状、列表样式、材质（玻璃 / 实色 / 描边）、浮层形态和动效都跟各自平台的规范走：Android 是 Material 3，iOS 和 macOS 是 Apple 的规范，Windows 是 Fluent，Linux 是 GNOME（libadwaita），见 §9。共用样式只写中性的底子，平台差异全部写在 `packages/ui/src/skins/<端>.css` 里（`html[data-platform=<端>]` 下的规则），组件不分叉；每个发布包只带自己那一份皮肤。
5. **诚实的状态。** 加载、空、错误、离线、演示数据都有明确样子（§8），不用空白冒充“没有数据”，不用转圈冒充“正在同步”。
6. **离线优先、首帧不等网络。** 首帧只画本机已有的数据；同步结果到了再增量更新。
7. **可访问。** 所有文字组合 ≥ 4.5:1；课程色条、强调色填充、焦点环、**控件边界**等承载信息的图形 ≥ 3:1（脚本校验，见 §2.4）。触控目标 iOS 44 pt / Android 48 dp；全键盘可达；尊重“减少动态效果”。
   控件边界：输入框描边、次要按钮描边、开关关闭态轨道、复选框边框统一用 `control` 令牌（对 bg / bgSunken / surface / surfaceRaised 四种底色都 ≥ 3:1，WCAG 1.4.11）；装饰性分隔线仍用更浅的 line / lineStrong。

视觉谱系：借鉴了一类桌面 AI 客户端的“暖纸 + 衬线标题 + 陶土色强调 + 细线”语言，但**不使用**任何第三方的名称、商标、标志、星芒形状或专有字体；全部使用系统字体栈，不打包中文字体。品牌标志沿用 `assets/brand` 的 SuperJLU 标志（自动描摹简化成单路径，636 B，见 `packages/design/scripts/brand.mjs`）。

## 2. 颜色

### 2.1 语义色（浅色 / 深色）

| 令牌 | 浅色 | 深色 | 用途 |
|---|---|---|---|
| bg | #F4F2EC | #252421 | 页面底色 |
| bgSunken | #ECE9E1 | #1D1C1A | 侧边栏、分段控件槽、搜索框底 |
| surface | #FBFAF7 | #2D2C29 | 卡片、列表组、课表网格 |
| surfaceRaised | #FFFFFF | #363430 | sheet、对话框、菜单、选中的侧边栏项 |
| line / lineStrong | #E2DDD2 / #CDC7BA | #3D3B37 / #524F49 | 细线 / 午休分隔线、sheet 把手（装饰，不承载状态） |
| control | #8A8478 | #837E75 | 控件边界：输入框描边、次要按钮描边、开关关闭态轨道、复选框边框（≥ 3:1） |
| ink / ink2 / ink3 | #1F1D1A / #57534B / #6B675F | #F2EFE8 / #C4BFB4 / #A39E94 | 正文 / 次要 / 辅助（ink3 仍满足 4.5:1） |
| accent | #A94B28 | #E3936F | 强调文字、链接、当前项图标 |
| accentFill / accentFillPress | #B4532F / #9C4523 | #D47B55 / #C76E49 | 主按钮、今天日期胶囊、已选周次 |
| onAccent | #FFFFFF | #1F1D1A | accentFill 上的文字 |
| accentSoft | #F4E6DE | #43302A | 强调浅底（正在上、空状态图标底、Android 选中指示） |
| focus | #B4532F | #E3936F | 焦点环（2px，偏移 2px） |
| ok / okSoft | #2B734A / #E2EEE5 | #7CC398 / #21342A | 成功 |
| warn / warnSoft | #8F5C08 / #F5E9D2 | #E2B25C / #3A301C | 警告、调课标记 |
| bad / badSoft | #B3261E / #F7E0DC | #F08C80 / #422522 | 错误、停课标记、危险按钮 |
| info / infoSoft | #33669B / #E0E9F2 | #8DB4E2 / #212E3D | 提示横幅 |
| hover / press | ink 4% / 8% | 白 5% / 9% | 悬停、按下叠加层 |
| scrim | ink 35% | 黑 55% | 浮层遮罩 |
| cancelledBg / cancelledInk | #ECE9E1 / #6B675F | #33322F / #A39E94 | 停课课块 |
| today / nowLine | accentFill 7% / #B4532F | accent 10% / #E3936F | 今天列底色 / 当前时间线 |
| skeleton / skeletonHi | #E9E5DC / #F4F1EB | #34332F / #3D3B37 | 骨架屏 |
| glass / glassBorder | #FBFAF7DC / #1F1D1A14 | #2D2C29DC / #FFFFFF1A | 毛玻璃材质底色（约 86% 不透明，保证 ≥ 4.5:1 对比）/ 1px 半透明描边 |

### 2.2 课程色板（12 色，浅深两套）

在 OKLCH 里等亮度取 12 个色相（相邻色相差 ≥ 30°，顺序打散以便相邻课程不撞色）：
浅色 `bg = L0.94 C0.026`、`ink = L0.40 C0.08`、`bar = L0.60 C0.115`；深色 `bg = L0.34 C0.038`、`ink = L0.90 C0.05`、`bar = L0.72 C0.105`。
c6（青）在 sRGB 色域边缘，手工微调到色域内。

| 键 | 色相 | 浅色 bg / ink / bar | 浅 ink:bg | 浅 bar:surface | 深色 bg / ink / bar | 深 ink:bg | 深 bar:surface |
|---|---|---|---|---|---|---|---|
| c0 | 255 | #E0ECFD / #284972 / #4E82C3 | 7.69 | 3.79 | #2B394C / #C8E0FF / #77A7E5 | 8.68 | 5.61 |
| c1 | 45 | #FBE6DD / #6A3820 / #B86842 | 7.94 | 3.95 | #493227 / #FCD4C3 / #DB8F6C | 8.67 | 5.42 |
| c2 | 165 | #DCF1E7 / #0A553D / #25956F | 7.47 | 3.59 | #243E33 / #C0E9D6 / #5DB994 | 8.76 | 5.87 |
| c3 | 315 | #F2E6F7 / #583965 / #9A6AAF | 7.97 | 3.98 | #3F3246 / #EBD5F5 / #BD90D2 | 8.75 | 5.38 |
| c4 | 105 | #EDEDD9 / #4E4A09 / #8B8321 | 7.68 | 3.75 | #3B3922 / #E2E0BB / #AEA856 | 8.70 | 5.68 |
| c5 | 15 | #FCE5E5 / #6C343A / #BA616A | 7.98 | 4.02 | #4A3032 / #FED1D3 / #DE898F | 8.68 | 5.37 |
| c6 | 195 | #D8F1F0 / #005455 / #009595 | 7.40 | 3.51 | #1E3E3E / #B8E9E8 / #40B9B9 | 8.74 | 5.89 |
| c7 | 75 | #F6E9D9 / #604008 / #A87520 | 7.87 | 3.85 | #443521 / #F2DABA / #CB9B55 | 8.73 | 5.56 |
| c8 | 285 | #E9E9FD / #444171 / #7A75C2 | 7.83 | 3.91 | #36354B / #DADAFF / #9E9BE4 | 8.74 | 5.49 |
| c9 | 135 | #E4EFDE / #345123 / #618F46 | 7.54 | 3.64 | #2F3C28 / #D0E6C5 / #88B370 | 8.79 | 5.80 |
| c10 | 345 | #F9E5EF / #663551 / #B06290 | 7.97 | 4.03 | #46303C / #F8D1E6 / #D489B4 | 8.72 | 5.34 |
| c11 | 225 | #DAEFF8 / #005068 / #008EB4 | 7.53 | 3.64 | #213C47 / #BCE6F7 / #50B2D6 | 8.77 | 5.77 |

约定：课程颜色在数据里存**键**（`c0`…`c11`），不存 hex。UI 渲染为 `var(--cN)` / `var(--cN-ink)` / `var(--cN-bar)`，主题切换零成本；小组件从 `WidgetSnapshot.theme` 里按键取色。
UI 的兼容映射（`pages/schedule/logic.ts: courseKey`）：键原样使用；核心默认的 7 个自动配色 hex（沿用 v1，见 `CORE_AUTO`）视为“未指定”，按课程名哈希到 12 色；其他 hex（用户选的颜色）映射到 OKLab 色相最近的键；其余字符串按 FNV 哈希稳定分配。

### 2.3 用色规则

- 文字只用 ink / ink2 / ink3 / accent / 语义色；不要把课程 bar 色当文字色。
- 语义色文字一律放在对应 Soft 底上（`bad` on `badSoft` 等）。
- 深色模式不是反相：底色是暖炭灰，不用纯黑；强调色提亮并降饱和。
- 原生部件（小组件、托盘）用生成的同名色值，不自己取色。

### 2.4 对比度（脚本实测，`packages/design/test/design.test.mjs` 强制）

| 组合 | 浅色 | 深色 |
|---|---|---|
| ink / bg | 15.02 | 13.52 |
| ink2 / surface | 7.33 | 7.62 |
| ink3 / surfaceRaised（最差的正文组合） | 5.63 | 4.66 |
| accent / bg | 5.04 | 6.41 |
| onAccent / accentFill | 4.98 | 5.42 |
| accent 文字 / 今天列（today 叠在 surface 上） | 4.92 | 4.80 |
| ok / warn / bad / info 各自在 Soft 底上 | 4.82 / 4.72 / 5.18 / 4.87 | 6.37 / 6.64 / 5.77 / 6.41 |
| cancelledInk / cancelledBg | 4.64 | 4.81 |
| accentFill / surface（图形，≥ 3） | 4.77 | 4.50 |
| control / bg · bgSunken · surface · surfaceRaised（控件边界，≥ 3） | 3.32 · 3.06 · 3.56 · 3.72 | 3.85 · 4.22 · 3.46 · 3.08 |
| 开关白色滑块 / control 轨道 | 3.72 | 4.03 |
| 课程 ink / bg（12 色最差） | 7.40 | 8.67 |
| 课程 bar / surface（12 色最差，图形 ≥ 3） | 3.51 | 5.34 |

## 3. 字体

只用系统字体栈，不打包字体文件（中文字体动辄数 MB，且各平台自带的苹方/微软雅黑/思源/Noto 已足够好）。

- **无衬线（界面、正文）**：-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", Roboto, Ubuntu, Cantarell, system-ui, sans-serif
- **衬线（大标题、页标题、sheet 标题、空状态标题、品牌字）**：ui-serif, "New York", "Iowan Old Style", Charter, Georgia, "Songti SC", STSong, "Noto Serif CJK SC", "Source Han Serif SC", "Noto Serif SC", "Noto Serif", "Microsoft YaHei UI", serif
  （Windows 没有合适的系统中文衬线体，退到微软雅黑，保持字重 500 即可。）
- **等宽**：ui-monospace, "SF Mono", "Cascadia Mono", Consolas, "JetBrains Mono", Menlo, "DejaVu Sans Mono", monospace
- 数字列（时间、周次、成绩）加 `font-variant-numeric: tabular-nums`（`.num`）。

### 字阶（px：字号 / 行高 / 字重 / 字体）

| 名称 | 移动端 | 桌面端 | 用途 |
|---|---|---|---|
| largeTitle | 34/40/600 衬线 | 30/36/600 衬线 | iOS 大标题（字距 -0.025em） |
| title1 | 26/32/600 衬线 | 26/32/600 衬线 | 桌面页标题、关于页（字距 -0.02em） |
| title2 | 21/27/600 衬线 | 20/26/600 衬线 | sheet 标题、空状态标题（字距 -0.015em） |
| title3 | 17/22/600 | 15/20/600 | 卡片标题、列表强调 |
| body | 15/22/400 | 14/20/400 | 正文 |
| callout | 14/20/400 | 13/18/400 | 按钮、列表值、横幅 |
| subhead | 13/18/400 | 12/16/400 | 副标题 |
| footnote | 12/16/400 | 11.5/15/400 | 说明、表单标签 |
| caption | 11/14/500 | 11/14/500 | 角标、徽标 |

CSS 里用 `.t-large-title`…`.t-caption`；Swift 用 `SJTheme.Font`；Android 用 `sj_dimens.xml` 的 `sj_type_*`。

## 4. 间距、圆角、边框、阴影

- **间距**（4 的倍数，另有 2/6/10/14/18 半档）：0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 24, 32, 40, 48, 64。页面左右边距：移动 16、桌面 24；语义布局令牌：卡片内边距 `cardPad` 18 / `cardPadDesktop` 24、区块间距 `sectionGap` 24、列表行高 `rowMinHeight` 52 / `rowMinHeightDesktop` 44。
- **圆角**：xs 6（角标）、sm 10（焦点环、菜单项、行图标底）、md 12（按钮、课块、节次格）、field 14（输入框、指标子卡）、lg 18（列表组、横幅、菜单、轻提示）、xl 20（卡片、Hero 卡、桌面对话框）、sheet 28（移动端 sheet 顶角）、pill 999（徽标、分段控件、搜索框、悬浮底栏、芯片胶囊）。
- **边框**：hairline 1px（`line` / 半透明 `glassBorder`），焦点环 2px + 偏移 2px，课块内嵌胶囊色条 2–3px。
- **阴影**：浅色模式用极淡暖色双层影（接触影 + 环境影），深色模式用顶部微光内描边（`inset 0 1px 0`）配合柔和托底影——`card`（卡片、列表组）、`sm`（选中的侧边栏项、分段滑块、次要按钮）、`md`（悬浮底栏、菜单、工具条）、`lg`（sheet、对话框、toast）。

## 5. 动效

| 时长 | ms | 用途 |
|---|---|---|
| instant | 80 | 按下缩放 |
| fast | 140 | 悬停、菜单出现、浮层退出 |
| base | 200 | 开关、分段滑块、对话框出现 |
| slow | 280 | 进度、sheet 退出 |
| page | 320 | iOS 子页推入、翻周 |
| sheet | 380 | 移动端 sheet 上滑 |

缓动：standard `cubic-bezier(0.2,0,0,1)`、decelerate `(0,0,0.2,1)`（进入）、accelerate `(0.4,0,1,1)`（退出）、emphasized `(0.32,0.72,0,1)`（进度、收起）、spring `(0.22,1.18,0.36,1)`（sheet 弹出、分段滑块、开关滑块）。交互反馈包括按压缩放 `0.97`、顶层卡片与列表组入场轻微上浮淡入（错峰 25ms，最多 75ms）及骨架屏斜向流光。

**减少动态效果**：系统设置或宿主 `AppInfo.reduceMotion` 为真时，`html[data-reduce-motion]` 与 `@media (prefers-reduced-motion: reduce)` 将所有时长令牌置 1ms，并关闭入场动画（`--rise: none`）、按压缩放（`--ps: 1`）、骨架屏流光与“正在上”圆点呼吸，转圈减速到 2.4s 一圈。浮层关闭时跳过退出动画直接移除。
另生成了不受减少动态影响的 `--dur-fade: 120ms`，留给确实需要保留的透明度过渡；目前没有组件使用它。

## 6. 图标

- 24×24 网格、2px 安全边距，**1.5px 线宽**、圆头圆角、无填充，`stroke=currentColor`（颜色随文字）。手绘感：允许轻微不对称，不用几何完美的圆角矩形堆砌。
- 源文件：`packages/design/icons/<名字>.svg`（只写 path/circle 等形状，不写颜色与线宽）；生成器合成 sprite（`generated/icons.svg`）和内联到 `index.html` 的精简 sprite（根节点 `class="sj-sprite"`，无 style 属性，满足严格 CSP）。
- 使用：`<Icon name="schedule" />`（20px）、`size="sm"`（16px）、`size="lg"`（28px）。纯装饰图标对读屏隐藏；单独表达含义时给 `label`。
- 现有 49 个：schedule grades academic rooms exams notices more chevron-left/right/up/down plus close check search sync sliders sun moon monitor alert info help clock pin user trash edit undo eye-off external copy download share filter logout wifi-off lock sidebar swap ban star link arrow-right dots file image globe location。新增图标：加 SVG 文件 → `npm run gen -w packages/design` → `IconName` 类型自动更新。

## 7. 组件要点

完整用法见 `packages/ui/README.md`。

- **按钮**：primary（实心陶土色，每屏至多一个）/ secondary（白底描边）/ ghost / danger（浅红底红字）/ plain（文字链）。Android 下按钮与分段控件为胶囊形。图标按钮必须有 `label`（读屏 + 桌面悬停提示）。
- **列表组**：iOS inset grouped 风格；行高 ≥ 触控目标；分隔线从文字起始处开始。
- **分段控件**：radiogroup，全端统一胶囊形，方向键切换，滑块按弹性曲线平移；Android 下滑块是 accentSoft 胶囊。
- **开关**：iOS 51×31，桌面 34×20。
- **输入框**：标签在上，说明/错误在下（`aria-describedby`，错误时 `aria-invalid`）；移动端字号 16px 防 iOS 自动放大。
- **sheet / 对话框 / 菜单**：移动端 sheet 从底部上滑，可拖动把手或标题下拉关闭；桌面端同一组件显示为居中对话框。菜单在触屏设备上显示为 action sheet。所有浮层：焦点困在内部、背景 `inert`、Esc/返回键关闭、关闭后焦点还给触发元素。
- **toast**：深色反相小条，3 条封顶，4s（带“撤销”6s）；移动端在 tab bar 之上。
- **徽标 / 进度 / 转圈**：见 §8。

## 8. 状态规范

| 状态 | 样子 | 规则 |
|---|---|---|
| 首次加载（有缓存） | 直接显示缓存数据，顶部 2px 不确定进度条 | 首帧不等网络；不清空旧数据 |
| 首次加载（无缓存，正在同步） | **骨架屏**：与真实布局同形（课表是 8 列网格 + 若干课块形状），微光扫过 | 不用整页转圈；减少动态效果时骨架静止 |
| 按钮级等待 | 按钮内转圈替换图标，按钮禁用 | 不阻塞其他区域 |
| 空 | 双层同心圆形 accentSoft 图标底 + 衬线标题 + 一句说明 + 至多 3 个出口 | 每个区域只有一个空状态（对照 ui-B9）；文案说清“为什么空、下一步做什么” |
| 部分空（某周没课） | 网格照常，底部一行说明 | 不切换成大空状态 |
| 错误（可恢复） | 区域顶部横幅：图标 + 标题 + 原因 + “重试” | 保留旧数据；文案用 UserError.message，不出现技术细节 |
| 错误（操作失败） | toast（error） | 不打断当前页面 |
| 离线 | 顶部居中“离线 · 显示的是本机数据”胶囊 | 所有本地功能照常可用 |
| 演示数据 | “演示数据”胶囊（移动端顶部、桌面右下） | 一眼能分清演示与真实数据 |
| 页面代码加载失败 | 横幅 + 重试 | 懒加载块失败可重试，不白屏 |

## 9. 平台差异（同一品牌，各端原生）

由宿主 `AppInfo.platform` 写到 `<html data-platform>`，并派生 `data-form="mobile|desktop"`。每个平台一份皮肤：`packages/ui/src/skins/{android,ios,macos,windows,linux}.css`，只改令牌变量和组件外观，不改结构；发布构建只并入本端的一份（Apple 的包带 iOS + macOS），其余平台零成本。
各端都保留的：品牌色与课程色（对比度由脚本校验）、输入框的 `control` 描边（WCAG 1.4.11 的控件边界，平台原生样式里没有等价的 ≥3:1 边界时不让步）、触控目标下限、大字号重排规则。

### iOS
- **标题与工具栏**：系统字体粗体大标题（34pt），页面操作和返回是圆形玻璃按钮（返回只留箭头，文字给读屏）。
- **底栏**：悬浮的玻璃胶囊，左右留边；选中项是一枚浅灰胶囊 + 强调色图标与文字。课表 / 成绩 / 教室 / 通知 / 更多；考试、学业在“更多”里。
- **列表与控件**：内嵌分组列表（26pt 圆角、分隔线从文字起头）、胶囊按钮、加宽的胶囊开关、17pt 正文。
- **浮层**：底部 sheet 四周留 8pt 边、圆角与屏幕同心（34pt）；提示框两枚并排胶囊按钮。
- 子页从右侧滑入；**左边缘右滑返回**由 UI 自己实现（从左缘 24px 内起手、横向为主，页面跟手平移，超过 1/3 宽或速度够快就出栈，否则弹回）。宿主不要打开 WKWebView 的 `allowsBackForwardNavigationGestures`。
- 触感反馈：选择、成功、警告（宿主声明 `haptics` 能力时）。安全区：`env(safe-area-inset-*)` 与宿主下发的 `safeArea` 取最大值。

### Android（Material 3）
- **导航栏**：贴底的实色色调面（不悬浮、不模糊、无分隔线），选中项是 56×32dp 的胶囊指示器，标签 12sp。
- **标题**：常规字重 28sp；子页是小号顶栏（返回箭头 + 标题同一行）。
- **列表**：分段式分组（组内各行之间 2dp 间隙，首尾行大圆角、中间小圆角），无分隔线、无右箭头、图标不带底。
- **控件**：胶囊按钮（按下时圆角收紧）、色调次要按钮、8dp 描边筛选片（选中为色调填充）、描边分段按钮、M3 开关（52×32dp）、56dp 描边输入框、28dp 圆角对话框配右对齐文字按钮、通栏提示条。正文 16sp。
- **返回键**：宿主把系统返回转成 `{type:'back'}` 事件；UI 依次 关浮层 → 子页出栈 → 回课表 → `host.back.handled(false)` 交还系统。子页从下方淡入；浮层用底部 sheet。

### macOS
- **侧边栏**：悬浮的玻璃面板（四周 8pt 边、18pt 圆角），红绿灯落在面板里（隐藏标题栏，顶部留 52px，不显示品牌字）；32pt 行、灰色选中底、强调色图标。
- **工具栏**：页标题是 15pt 粗体小标题 + 副标题，右侧操作收在一枚玻璃胶囊里；返回是玻璃胶囊按钮。
- **控件**：13pt 正文、28pt 胶囊按钮、紧凑分组列表（40pt 行）、28pt 输入框；菜单项悬停用强调色填充。

### Windows（Fluent）
- **结构**：导航窗格直接落在窗口底色上（Mica 的层次），内容区是左上 8px 圆角、带 1px 描边的一层；选中项左侧一条 3px 强调色短杠，不加粗。
- **标题**：28px 半粗 Segoe UI Variable Display。
- **控件**：4px 圆角、1px 描边 + 加深的下沿；输入框下沿加重、聚焦时下沿变强调色；ToggleSwitch（40×20，关闭态描边）；分段控件选中项底部一条强调色短杠；筛选片是切换按钮（选中强调色填充）。
- **卡片与列表**：细描边、48px 行、通栏分隔线。**浮层** 8px 圆角；对话框底部是一条等宽按钮栏。

### Linux（GNOME / libadwaita）
- **结构**：实色侧边栏 + 1px 分隔线，顶上是居中的粗体窗口标题；34px 行、6px 圆角、灰色选中底、单色图标。
- **标题**：特粗（800）24px。**控件**：9px 圆角的粗体按钮（灰色填充 / 强调色），大按钮是胶囊；切换组式分段控件；46×26 开关。
- **盒装列表**：白底、12px 圆角、极细的环形描边、50px 行、通栏分隔线，组标题粗体。
- **浮层**：15px 圆角、居中排版的提示框配两枚等宽按钮；提示条是深色胶囊。

### 桌面共有（macOS / Windows / Linux）
- **侧边栏** 240px；窗口 < 900px 时收成 72px 图标栏；**最小窗口 720×520**，任何桌面宽度都不会退化成手机底栏。
- 页头是工具栏行：页标题 + 右侧操作，吸顶；标题字体与字号见上面各端。Windows / Linux 用原生标题栏。
- 悬停态：所有可点元素有 hover 底色；侧边栏项悬停显示快捷键；空白格悬停显示“可添加”。
- 浮层：sheet 变成居中对话框（圆角随平台）、菜单是锚定弹出菜单。
- 原生菜单 / 托盘：宿主通过 `{type:'command', name}` 发命令：`sync`、`settings`、`open-tab:<id>`。
- 键盘快捷键（⌘ 为 macOS，其余平台为 Ctrl）：

| 快捷键 | 作用 |
|---|---|
| ⌘1 … ⌘7 | 课表 / 成绩 / 考试 / 学业 / 教室 / 通知 / 更多 |
| ⌘R | 同步教务数据 |
| ⌘, | 设置（更多） |
| ⌘[ 或 Alt+← | 返回 |
| Esc | 关闭最上层浮层 |
| ← / → | 课表上一周 / 下一周 |
| T | 课表回到本周 |
| N | 添加课程 |
| Tab / Shift+Tab | 焦点在浮层内循环 |

## 10. 课表

- 网格：宽屏为节次列（节号 + 开始时间）× 周一至周日，没课的周末列收窄到 0.62；窄屏（容器宽 < 480px）隐藏当周无课的周六/周日列（有课的那天照常显示，仍可从「…」菜单添加周末课程），节次列仅显示节次号，课块字号降一档且课名最多 2 行、地点 1 行省略。午休/晚饭（第 4、8 节后）用实线 lineStrong 分隔，其余节次虚线。
- 今天：列底 `today`、表头日期变带微影的陶土色胶囊“今天”；当前时间线（2px nowLine + 带微光环的 9px 圆点）只画在今天列。
- 正在上 / 下一节：网格上方一张主视觉 Hero 卡片（淡暖渐变底 + 胶囊状态标签）；正在上时 accentSoft 底 + 进度条 + 带微光呼吸圆点；点卡片跳到那节课所在周并高亮该课块。
- 课块：圆角课程色 bg + 细微内描边 + 左侧内嵌圆角胶囊色条 + ink 文字；重叠课并排分列；小胶囊角标：**调**（warn，调入/补课）、**停**（bad，本周停课，课块变灰并划线）、**自**（自己添加的课）。
- 翻周：按钮、周次菜单、方向键、触控板横向滚动（累计 140px、冷却 700ms）、触屏**明确的横向快划**：位移 ≥ 120px 且 ≥ 35% 网格宽、用时 ≤ 900ms、水平/竖直 ≥ 2.5、速度 ≥ 0.3px/ms 才翻；轻扫、慢拖、斜划、竖滑都不翻（竖滑交给页面滚动，`touch-action: pan-y`）。拖动时有 ≤ 56px 的橡皮筋跟手反馈。
- 添加课程（修 ui-B1）：每个格子带 `data-d`（星期）/`data-p`（节次）。鼠标**双击**空白格、触屏**同格双击**（350ms 内）或**长按** 500ms 打开“添加课程”，按空白格预填星期、节次（奇数节与下一节成对、偶数节与上一节成对，只在都空时）和本周；单击只提示“双击添加课程 / 再点一次或长按添加”。触屏打开后吞掉合成的 click，防止落在刚弹出的 sheet 遮罩上。
- 所有修改操作给“撤销”。

## 11. 多端产物（`packages/design/generated/`）

| 文件 | 消费方 |
|---|---|
| tokens.css | Web UI（`:root` 浅色、`[data-theme=dark]`、未设置时跟随 `prefers-color-scheme`、`[data-form=desktop]` 字阶、`[data-reduce-motion]`） |
| tokens.ts | Web UI 的 TS 常量（颜色、课程色、布局、动效、图标名、精简 sprite、品牌路径） |
| tokens.wxss | 微信小程序 |
| apple/SJTheme.swift | iOS / macOS 原生部件与小组件（SwiftUI 动态浅深色） |
| android/values/sj_colors.xml、values-night/sj_colors.xml、values/sj_dimens.xml | Android 原生部件与小组件 |
| c/sj_theme.h | Windows / Linux 托盘等 C/C++ 代码 |
| widget-theme.json、widget-strings.json | `WidgetSnapshot.theme` / `strings`（核心组装快照时直接引用） |
| icons.svg、brand-mark.svg | 图标 sprite、品牌标志 |

`npm run check -w packages/design` 校验生成物与 tokens.json 同步；测试会真的编译 Swift（macOS + iOS 模拟器 SDK）、C99/C++17 头文件并解析 Android XML。
