# SuperJLU Atlas 命令行与 MCP

桌面命令行与 SuperJLU App 使用同一份账号、会话和同步数据。先在 App 登录并同步，或在终端运行 `superjlu login` 和 `superjlu sync`。以下命令假定 `superjlu` 已在终端搜索路径中。也可以直接使用下表的程序路径。

| 系统 | 启动 MCP |
| --- | --- |
| macOS | `"/Applications/SuperJLU.app/Contents/Helpers/superjlu" mcp` |
| Windows | `superjlu.exe mcp` |
| Linux | `/usr/bin/superjlu mcp` |

Windows 客户端配置里的 `command` 使用实际安装路径，例如 `C:\Tools\SuperJLU\superjlu.exe`。请按安装位置调整 macOS 和 Linux 的路径。

## 命令示例

```sh
superjlu login --user 邮箱前缀 --save-credentials
superjlu login --vpn
superjlu login --no-auto-captcha
superjlu status --check --json
superjlu sessions list
superjlu sessions keepalive
superjlu sessions check vpn
superjlu sync
superjlu sync --what grades --json
superjlu fetch --term 2025-2026-2 --what exams --exams-out - > exams.csv
superjlu today
superjlu today --date 2026-09-09
superjlu today --week 2 --weekday 3
superjlu ics --reminder-minutes 15 > schedule.ics
superjlu ics - --first-monday 2026-09-07 < schedule.csv > schedule.ics
superjlu gpa - --json < grades.csv
superjlu gpa --scheme comprehensive --rule auto --term 2026-1 --json
superjlu gpa --official
superjlu gpa --list-rules
superjlu exams --all
superjlu rooms --list-campuses
superjlu rooms --list-buildings --campus 01
superjlu rooms --campus 01 --date 2026-09-09 --periods 3-4 --seats 60-
superjlu rooms --list-fields
superjlu rooms --campus 01 --weeks 2-3,5 --weekday 3 --exam-seats 80- --field SFKT=1
superjlu plan --refresh --status 已修 --nature 必修
superjlu explore --json > jlu_explore_report.json
superjlu --demo today --week 1 --weekday 1
superjlu adjustments
superjlu oa notices --category 179577 --keyword 图书馆
superjlu oa detail 通知ID
superjlu oa subscribe add -k '讲座,奖学金' --dept 教务处 --category 179577
superjlu oa subscribe list
superjlu oa subscribe remove 订阅ID
superjlu oa watch --once --json
superjlu college
superjlu college 计算机 --refresh
superjlu campus
superjlu campus --probe
superjlu route webvpn
```

- `superjlu <命令> --help` 显示该命令的选项。日期、教学周与考试倒计时均按北京时间。
- 登录时密码和验证码均关闭回显。自动识别图形码失败后，终端会显示新图片并提示输入四位数字。用 `--no-auto-captcha` 或 `--show-captcha` 可直接手填。微信码在「智慧吉大」的统一身份认证消息中查看，密码提示处按回车可使用已保存的密码。
- `status --check` 验证教务。 `sessions list` 可查看教务、WebVPN、统一认证、缴费、选课、学在吉大、图书馆和 OA。 `sessions check <站点>` 用当前站点会话执行只读检查。 `sessions clear <站点>` 清除该站点的应用内会话。 `sessions clear` 退出当前账号，可加 `--forget-password`。
- `sync --what` 支持 `all`、`schedule`、`grades`、`exams`、`calendar`、`periods`、`officialGpa`、`completion`、`plan`、`adjustments`、`notices`。 `--force-login` 进入交互登录。 `--term 2025-2026-2` 单独保存指定学期的课表、校历、考试或调课。其他资料沿用各自的查询范围。
- GPA 可按方案 ID 或名称计算。 `--rule` 可取 `jlu-2016`、`jlu-new`、`reported`、`auto`，省略时使用 App 设置。 `gpa --list-rules` 可看规则的核实状态。 `--term` 接受逗号分隔的学期。考试默认包含时间待定项，`--all` 同时显示已结束的考试。
- 空教室多周查询返回每周都空闲的教室。JSON 中的 `items` 是交集，`results` 是逐日明细。 `--exam-seats` 筛考试座位数，`--list-fields` 显示教务可用筛选字段，`--field 字段=值` 可重复使用。培养方案可用 `--nature` 同时匹配课程性质和类别。
- `oa notices` 默认读取校内通知缓存。带数字栏目或关键词时主动查询 OA，搜索结果也可能来自正文匹配。 `college <栏目> --refresh` 可单独刷新公开学院栏目。 `oa watch` 默认每 30 分钟检查一次。每个栏目第一次只记录现有条目，此后新命中会写进历史并提交给系统提醒。可用 `--once` 只运行一轮，用 Ctrl+C 退出持续检查。
- `explore`、`gpa --probe`、`plan --probe`、`rooms --probe`、`oa notices --probe` 输出已知接口的脱敏诊断，包括状态、行数和耗时。 `campus --probe` 检查直连与 WebVPN 门户的连通性。

### 机器输出与退出码

`--json` 将单次结果写为一行 UTF-8 JSON。失败时返回包含 `error.code` 和 `error.message` 的对象，`status`、`sync` 与 `campus --probe` 在返回非零退出码时也可输出各自的状态数据。持续运行的 `oa watch --json` 每次检查输出一行。登录提示走终端错误输出，`ics --json` 返回 `{"ics":"…"}`。

| 退出码 | 含义 |
| --- | --- |
| 0 | 操作成功 |
| 1 | 登录、网络或服务操作失败 |
| 2 | 命令参数无效、缺少本地数据或同步有失败模块 |
| 3 | 教务会话需要重新登录 |
| 130 | 交互输入结束或取消 |

### 从 v1 迁移

- `fetch` 与 `sync` 共用核心同步。通过 `--schedule-out`、`--grades-out`、`--exams-out` 导出对应 CSV。现有桌面终端可将路径设为 `-`，再用 shell 重定向到文件。每次重定向一份 CSV。
- `today`、`ics`、`gpa`、`exams` 可从标准输入读取 v1 CSV。例如 `superjlu today - --week 1 --weekday 1 < schedule.csv`。 `ics --first-monday` 用于为这次导出指定开学周一，缺节次时间的课次会跳过并提示。直接使用文件路径的终端需接入核心 `CliFileIo`，支持该接口时也可通过 `-o` 为日历和诊断指定输出路径。
- 在桌面 App 打开演示模式，或运行 `superjlu --demo today --week 1 --weekday 1` 查看离线示例。v1 的 `ui --demo` 启动 Python 本地网页服务。Atlas 的图形界面由桌面 App 提供。
- 首次迁移会保留旧离线资料和可读的已保存凭据。旧会话和资料的账号归属需要确认，请重新登录。未确认归属的离线资料留在未登录的视图。
- MCP 默认读取 App 数据。宿主接入核心的 `CoreOptions.mcpFiles` 后，`JLU_SCHEDULE_CSV`、`JLU_GRADES_CSV`、`JLU_EXAMS_CSV` 可分别覆盖该进程的数据源。现有原生宿主仍使用 App 数据。

## 配置 Claude Desktop 与 Cursor

Claude Desktop 在设置的开发者页打开配置文件。也可以编辑 macOS 的 `~/Library/Application Support/Claude/claude_desktop_config.json` 或 Windows 的 `%APPDATA%\Claude\claude_desktop_config.json`。保存后完全退出并重开 Claude Desktop。[MCP 本地服务配置指南](https://modelcontextprotocol.io/docs/develop/connect-local-servers)

Cursor 可将相同的 `mcpServers` 配置放到项目的 `.cursor/mcp.json`，也可放到 `~/.cursor/mcp.json` 供本机各项目使用。保存后在客户端的 MCP 设置确认 `superjlu` 已连接。[Cursor MCP 配置文档](https://cursor.com/docs/mcp)

下面以 macOS 为例。Windows 将 `command` 换成例如 `"C:\\Tools\\SuperJLU\\superjlu.exe"`，Linux 换成 `"/usr/bin/superjlu"`。如果已有其他服务，将 `superjlu` 条目加进现有的 `mcpServers`。

```json
{
  "mcpServers": {
    "superjlu": {
      "command": "/Applications/SuperJLU.app/Contents/Helpers/superjlu",
      "args": ["mcp"]
    }
  }
}
```

客户端启动子进程后，通过标准输入输出交换逐行 JSON。MCP 直接读取已同步数据。空教室查询、通知详情和显式刷新可能使用已保存的校园会话。核心 MCP 查询及会话续期的结果只保留在当前进程内存。登录、连接设置和订阅管理可在 App 或 CLI 完成。学业重算在 App 中操作。

可在客户端试问「今天第几节上课」「按保研方案和 reported 规则计算本学期绩点」「查周三第 3–4 节前卫校区的空教室」。如果客户端支持选择资源，可以使用以下 URI。

| 资源 | URI |
| --- | --- |
| 今天课表 | `superjlu://schedule/today` |
| 本周课表 | `superjlu://schedule/week` |
| 成绩概要 | `superjlu://grades/summary` |
| 未结束考试 | `superjlu://exams/upcoming` |

列表型工具通常默认返回 20 条，每页最多 50 条。用响应里的 `nextOffset` 作为下一次调用的 `offset`，到 `null` 为止。长条目会缩小当页条数。通知正文每段最多 4,000 个 UTF-16 代码单元，用 `nextTextOffset` 继续读。服务进程每 60 秒计数窗口接受 120 次工具调用。空教室工具接受 `weeks` 与 `weekday`，多周返回交集。 `oa_new_matches` 的 `since` 以北京时间的命中时间为准。

MCP 支持 `2026-07-28` 的 `server/discover` 和逐请求版本声明，也接受旧客户端的 `initialize`。客户端取消查询后服务停止发送该请求的结果，已发出的校园请求由核心结束。所有协议版本均有 JSON 文本结果。MCP 自 `2025-06-18` 起也会收到 `structuredContent`。[MCP 版本规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)

## 共享档案和学期覆盖

支持 `store-cas` 的宿主让 GUI 和 CLI 按同一份加密档案的修订号保存，MCP 读取同一份档案。遇到其他实例先写入时，核心读取新修订号，再把本次改动应用到最新档案。连续冲突会报告未保存。非条件写入宿主的状态和诊断会显示「该宿主不支持多实例安全写入」。核心在写入前后核对档案，发现覆盖时报告冲突。独立实例仍可能同时通过写前核对。偏好修改仍会传输完整加密档案。

GUI 接到宿主的 `storeChanged` 通知会重读共享档案并更新界面。前台恢复、窗口获焦或开始下一项异步操作时也会重读。本地存储因密钥缺失或密文损坏重置后，界面可通过 `state.get().storageReset` 显示重新登录提示。用户确认时调用 `notices.dismissStorageReset()`，确认会保存在新档案中。

快照的 `termBoundary` 是最后一周结束后的第一天，`coveredThrough` 是快照覆盖的最后一天，均使用北京时间。只同步校历、缺少开学日期或第一天课次缺节次时间时，覆盖日期为 `null`。确认同步的空课表可以覆盖到学期末。快照预算为 256 KiB，按未压缩 JSON 的 UTF-8 字节计。超过预算时先省去可选的教师名，再从当天起保留可容纳的完整日期并调整覆盖日期。提醒计划独立提交，提醒页使用宿主回报的实际登记日期。设备休眠、进程退出后的提醒恢复和跨学期刷新由原生宿主负责。

教务当前学期查询暂时失败时，已保存的有效学期可继续刷新，状态标为学期未确认。整体调课端点沿用旧版探测参数。旧版留存样例为空。本轮用合成响应验证了完整的前后星期和对应周次，以及有原始课程和新课次的记录。其余结构待录制样本确认。订阅会匹配已取得的正文，后台查询只使用列表和已缓存的正文。

## 微信共享核心兼容目标

最低微信基础库为 **2.21.3**，用于加密读取和保存小程序档案。iOS 的编译兼容基线选为 **iOS 12 JavaScriptCore**，Android 选为 **Chrome 67 同代 V8 的语言特性**。微信基础库版本和设备上的 JavaScript 引擎分别核对，设备基线须在真机上验收。

CJS 以 ES2017 生成，并在构建中扫描超出目标的正则、语法和已知较新 API。所需辅助函数随产物编译。应用整体目标仍以设备验收为准。可在仓库根目录复核离线包：

```sh
node packages/core/scripts/check-wechat.mjs wechat/miniprogram/vendor/core.js wechat/miniprogram/vendor/offline.js
```

[微信小程序运行环境](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/env.html) · [微信存储接口定义](https://raw.githubusercontent.com/wechat-miniprogram/api-typings/master/types/wx/lib.wx.api.d.ts#L11915) · [腾讯云小程序运行环境](https://main.qcloudimg.com/raw/document/product/pdf/1593_91178_cn.pdf#page=137)
