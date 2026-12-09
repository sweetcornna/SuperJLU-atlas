# 03 · 技术路线的判定规则（测量前写定，2026-12-08）

> 先写规则再测量，避免看了数据再找理由。原型统一实现 02 里的课表 + 成绩设计，数据来自真实 `packages/core`（演示模式 `app.demo.enter()`），不用手写假数据。

## 1. 候选路线

| # | 路线 | 说明 |
|---|---|---|
| R1 | 共享 Web UI 深度原生化 | 保留 packages/ui；弹簧物理（自写，WAAPI 合成层动画）、跟手可打断转场、平台专属组件；宿主可提供原生 tab bar / 触感等，WebView 画内容 |
| R2 | 原生 UI + 共享核心 | SwiftUI（iOS/macOS）、Jetpack Compose（Android）、WinUI 3、GTK4/libadwaita；核心在各端 JS 引擎里跑（Apple: JavaScriptCore；Android: 需自带 JS 引擎或隐藏 WebView） |
| R3 | 混合 | 课表、成绩原生实现，其余页面仍是 Web；一个 App 里同时有原生 UI 和 WebView + 核心 |
| R4（纸面） | React Native / Flutter / Compose Multiplatform / Tauri | 只做纸面评估：RN 无官方 Linux、Flutter 与 CMP 自绘非原生控件且要另嵌 JS 引擎、Tauri 与现状同属 WebView 路线 |

## 2. 指标与测法

| 指标 | 测法 | 平台 |
|---|---|---|
| 掉帧 | 脚本驱动同一组交互（翻周拖动、sheet 拖动、列表滚动、子页推入），记录帧间隔：Web 用 rAF 采样 + 合成层动画；原生用 CADisplayLink / Choreographer；Android 另读 `dumpsys gfxinfo` | macOS 真机（可信）；iOS 模拟器、Android 模拟器（只作相对比较） |
| 启动到可交互 | 冷启动进程创建 → 首屏内容画出（Web：`ui.ready`；原生：首帧内容回调） | iOS 模拟器、Android 模拟器、macOS |
| 转场流畅度 | 同上帧数据 + 录屏逐帧看是否跟手、能否中途接住 | 同上 |
| 安装包 | Release 包内文件字节和 / APK 字节 | iOS、Android、macOS |
| 内存 | iOS/macOS `footprint`（含 WebContent 进程）；Android `dumpsys meminfo` PSS | 同上 |
| 开发与维护成本 | 原型代码行数 × 需实现的端数；每新增一个功能要改几处；测试是否要分端重写 | 全部 |
| 观感 | 同一页面原型并排截图，与平台系统 App 的做法对照 | 全部 |
| 一致性风险 | 功能 / 数据 / 计算结果是否仍由同一份 core 产出；UI 侧逻辑是否要分端复写 | 全部 |

所有耗时取交替运行的中位数（本机有其他负载）。模拟器 / 模拟器的帧数据只用于路线间相对比较，不当绝对值。

## 3. 判定规则

1. **底线（任何路线不满足即淘汰）：** 功能、数据、计算结果与现状一致且 core 不分叉；体积与启动不比现状差（若变差，必须有用户可感知的收益并重新立预算）；可访问性不降。
2. **R2 胜出条件（全部满足）：** (a) 在同一交互上，R1 原型的掉帧 / 不跟手问题在调优后仍明显（macOS 真机掉帧率 > 2% 或 iOS/Android 模拟器上比 R2 高 3 倍以上），且 R2 没有；(b) R2 的包体与启动在可接受范围（包体增量 < 3 MB/端，冷启动不慢于现状）；(c) 四种原生 UI 的维护成本被判定可承受（UI 代码量 ≤ 现状的 3 倍，且 Linux / Windows 有可行实现与测试路径）。
3. **R3 胜出条件：** R1 在课表 / 成绩两页上达不到 2(a) 的流畅度，而其余页面达得到；且 R3 同时加载两套运行时的启动与内存开销 ≤ 现状 + 25%。
4. **否则选 R1**，并把 R1 中“必须由宿主原生提供才像原生”的部件（例如 iOS 26 液态玻璃 tab bar、触感、系统 sheet）单独列出，按收益 / 成本决定哪些交给宿主。
