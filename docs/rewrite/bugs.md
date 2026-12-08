# Bug 台账（基线 v1.3.4）

状态：open / repro（已有复现测试）/ fixed（新实现中修复并有回归测试）/ wontfix（说明理由）/ n/a（随重写消失，说明理由）。
来源：core = inventory/core.md §11；ui = inventory/ui.md §6；plat = inventory/platforms.md §7；readme = README 已知问题；run = 本次运行发现。

| ID | 来源 | 摘要 | 状态 |
|---|---|---|---|
| R1 | readme | 应用内检查更新仍指向已失联的原仓库 Runa-Asahi | open |
| R2 | readme | v1.2.0 检查更新总说没有新版本（旧客户端无法远程修复；新版修正并在 README 引导手动升级） | open |
| R3 | readme | 国产 ROM 上 Widget 不刷新 | open |
| R4 | readme | 小程序本地缓存没有额外加密 | open |
| R5 | readme | 小程序导入数据残留在剪贴板 | open |
| X1 | run | tests/test_ui_oa.py::test_notice_detail 稳定失败：OA 通知详情附件列表为空 | open |
| X2 | run | 测试套件会在真实系统钥匙串创建 jlu-toolkit/storage-key 条目（core B57 实锤：2026-12-08 06:11:54Z 由本机 pytest 创建） | open |
| X3 | run | uv run 会改写 uv.lock（锁文件与当前 uv 不一致） | open |
| core-B1…B58 | core | 见 inventory/core.md §11 | open |
| ui-B1…B20、S1…S5、P1…P7 | ui | 见 inventory/ui.md §6 | open |
| plat-7.2/7.3 | plat | 见 inventory/platforms.md §7.2、§7.3 | open |

## 审查第 1 轮（2026-12-08，三位独立审查员）

| 来源 | 条数 | 结果 |
|---|---:|---|
| REV1 网络/认证/加密（Claude Opus） | 13 | 12 fixed；REV1-10 partial（采样已对齐 Pillow；RGB 阈值待宿主实现 `decodeGray(…, {mask:'rgb-lt-50'})`） |
| REV2 通知/空教室/学业/更新（Codex） | 16 | 15 fixed；REV2-9 partial（核心 2,000,000 B 限额已生效；宿主 `maxBytes` 待接） |
| REV3 教务数据/课表/绩点/导入/装配（Codex） | 21 | 17 fixed；REV3-7 fixed（主 Agent 接线 MCP/CLI）；REV3-6 partial（Linux 无界面在线流程需宿主定时器）；REV3-18 partial（iOS 64 条上限后台续排待 Apple 宿主）；REV3-20 partial（ESM 已拆包，导入块 Brotli 25.6 KB 仍高于 20 KB） |

原始报告与逐条复现：reviews/core-net-security.md、core-notices-codex.md、core-data-codex.md（会话 scratchpad，未入库）。修复分支 fix-core-net、fix-core-data，每条均有同名回归测试。

### QA 观察（v1 行为，新核心需确认）
- QA-1（fixed，C8-4）新版同步保留有效的 0 学分成绩，计算绩点时仍排除。
- QA-2 一次同步同一应用最多进入 6 次、两个接口各请求 3 次（v1 64 次请求 vs Atlas 27 次）。
- QA-3 全局刷新只取 OA 前 5 页（75 条）。
- QA-4 空教室首次查询固定发 13 个视图脚本 + 16 个元数据请求。

## 审查第 9 轮

| ID | 修复 | 状态 |
|---|---|---|
| C9-2 | 考试页加回各学期仍待考的安排，历史考试和 CSV 继续按原学期读取。 | fixed |
| C9-3 | 个人修改先定位原条目 ID。原条目消失后，用教学班和原周次定位唯一条目。 | fixed |
| 微信考试（R9） | 只公布日期的考试在上海时间当天仍显示为待考，兼容旧书签的午夜占位。 | fixed |
| C8-4 / QA-1 | 微信书签和导入保留有效的 0 学分成绩，绩点仍排除。 | fixed |
| S16 | 核心计划包含已到点、未下课的提醒，沿用原 ID；宿主负责判断是否仍有待投递记录。 | 核心侧 fixed |
| importOverlay v1.4 | 报告实际写入的各学期条数，一次撤销还原整份多学期导入。 | 核心侧 fixed |

## 审查第 10 轮

| ID | 修复 | 状态 |
|---|---|---|
| C10-1 | 开学前后六周内，或缓存仍有上学期待考时，同步考试一并更新上学期缓存；考试的历史和导出继续按学期读取。 | fixed |
| C10-2 | 课表条目 ID 变化后先按原星期、节次和教学班定位，再用原周次和教室区分。旧版备份按原规则以同一时段的教学班或课程名匹配。 | fixed |
| C10-4 | 微信书签结果带版本号。旧版结果在预览时提示替换书签以获取完整成绩，仍可导入。 | fixed |
