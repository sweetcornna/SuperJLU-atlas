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
superjlu status --check --json
superjlu sessions list
superjlu sessions keepalive
superjlu sync
superjlu sync --what grades --json
superjlu today
superjlu today --date 2026-09-09
superjlu today --week 2 --weekday 3
superjlu ics --reminder-minutes 15 > schedule.ics
superjlu gpa --scheme comprehensive --rule auto --term 2026-1 --json
superjlu gpa --official
superjlu gpa --list-rules
superjlu exams --all
superjlu rooms --list-campuses
superjlu rooms --list-buildings --campus 01
superjlu rooms --campus 01 --date 2026-09-09 --periods 3-4 --seats 60-
superjlu rooms --campus 01 --weeks 2-3 --weekday 3
superjlu plan --refresh --status 已修
superjlu adjustments
superjlu oa notices --keyword 图书馆
superjlu oa detail 通知ID
superjlu oa subscribe add -k 讲座 --category 计算机学院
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
- 登录时终端关闭密码与微信验证码的回显。核心自动识别图形码，再提示到「智慧吉大」查看统一身份认证消息。对 App 已保存的账号，密码提示处按回车可使用已保存的密码。
- `status` 默认读取本地会话，`--check` 才联网确认。`sessions clear` 退出当前账号并清除关联会话和该账号的同步缓存，可加 `--forget-password` 清除已保存的密码。
- `sync --what` 支持 `all`、`schedule`、`grades`、`exams`、`calendar`、`periods`、`officialGpa`、`completion`、`plan`、`adjustments`、`notices`。有会话时直接使用。`--force-login` 进入交互登录。脚本可以先登录，再运行 `sync --json`。
- GPA 可按方案 ID 或名称计算。`--rule` 可取 `jlu-2016`、`jlu-new`、`reported`、`auto`。省略时使用 App 设置。新版规则的核实状态可用 `gpa --list-rules` 查看。可用逗号分隔多个学期。`gpa --official` 展示上次同步的教务官方绩点。
- `oa notices` 和 `college <栏目>` 默认读缓存，`--refresh` 刷新 App 中关注的栏目。`oa watch` 默认每 30 分钟检查一次，支持 `--interval` 与 `--once`。按 Ctrl+C 退出持续检查。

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

- `fetch` 是 `sync` 的别名。同步结果存到 App 数据目录。课表可用 `ics` 导出并由终端重定向到文件。成绩文件通过 App 导入后可用 `gpa` 计算。校历里的开学周一可在 App 设置。
- `explore`、各模块的接口探测选项与旧本地网页命令 `ui` 已移除。查看校园网络用 `campus --probe`，打开界面用桌面 App。
- 会话列表展示教务和 WebVPN，联网检查走教务。空教室按日期或教学周查普通座位数。旧版考试座位数、自定义教务字段、培养方案课程性质筛选，以及 OA 自定义数字栏目和单位订阅过滤没有相应入口。培养方案可用 `--group` 按课组筛选。
- CLI 与 MCP 的成绩、课表和考试来源统一为新版 App 数据，包括 App 导入的成绩和个人课表修改。旧版的 CSV 路径参数与 `JLU_*_CSV` 覆盖变量已停用。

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

客户端启动子进程后，通过标准输入输出交换逐行 JSON。MCP 可直接读取已同步数据。空教室查询、通知详情和显式刷新可能使用已保存的校园会话。登录、连接设置和订阅管理可在 App 或 CLI 完成。学业重算在 App 中操作。

可在客户端试问「今天第几节上课」「按保研方案和 reported 规则计算本学期绩点」「查周三第 3–4 节前卫校区的空教室」。如果客户端支持选择资源，可以使用以下 URI。

| 资源 | URI |
| --- | --- |
| 今天课表 | `superjlu://schedule/today` |
| 本周课表 | `superjlu://schedule/week` |
| 成绩概要 | `superjlu://grades/summary` |
| 未结束考试 | `superjlu://exams/upcoming` |

列表型工具通常默认返回 20 条，每页最多 50 条。用响应里的 `nextOffset` 作为下一次调用的 `offset`，到 `null` 为止。长条目会缩小当页条数。通知正文每段最多 4,000 个 UTF-16 代码单元，用 `nextTextOffset` 继续读。服务进程每 60 秒计数窗口接受 120 次工具调用。空教室工具每次查一个日期或一个教学周的某一天，查询多个教学周可用 CLI 的 `rooms --weeks`。

MCP 支持 `2026-07-28` 的 `server/discover` 和逐请求版本声明，也接受旧客户端的 `initialize`。客户端取消查询后服务停止发送该请求的结果，已发出的校园请求由核心结束。所有协议版本均有 JSON 文本结果。MCP 自 `2025-06-18` 起也会收到 `structuredContent`。[MCP 版本规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)
