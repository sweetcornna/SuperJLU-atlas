# 核心明文 HTTP 白名单

正式构建的明文 HTTP 白名单为空。旧版代码及仓库夹具中，核心使用的学校接口都有 HTTPS 入口。本表按仓库内证据整理。

| 核心用途 | 地址 | 离线依据 |
| --- | --- | --- |
| CAS 登录、验证码及登录票据 | `https://cas.jlu.edu.cn/tpass/` | `jlu_toolkit/jwxt.py` 的 `CAS_BASE` 和 `CAS_SERVICE`，以及 `packages/core/test/net/flow-fixtures.ts` |
| 教务、空教室、培养方案及学业 | `https://iedu.jlu.edu.cn/jwapp/` | `jlu_toolkit/endpoints.py`、`jlu_toolkit/meta.py`、`jlu_toolkit/rooms.py`，以及 `tests/fixtures/replay/` |
| 校外 WebVPN 入口与代理 | `https://vpn.jlu.edu.cn/` | `jlu_toolkit/webvpn.py`、`jlu_toolkit/campus.py`，以及 `packages/core/test/vpn/`；内层教务和 OA 使用各自的 HTTPS 地址 |
| OA 通知、正文及附件 | `https://oa.jlu.edu.cn/defaultroot/` | `jlu_toolkit/oa.py` 的 `HOST`，以及 `tests/fixtures/oa/`；正文中的旧链接仍按现有规则升级至 HTTPS |
| 学院与医院通知、正文及附件 | 通知目录声明的 HTTPS 域名，含 `jdyy.cn`、`jdey.com.cn`、`zrlyyy.com` 下的站点 | `jlu_toolkit/college.py`、`jlu_toolkit/data/college_catalog.json`，以及 `tests/fixtures/college/`；例如三院夹具的 HTTP 内部 OA 链接属于页面导航 |
| 校园服务入口与连通性探测 | CAS、教务、OA、VPN，以及校园服务列表中的 HTTPS 地址 | `jlu_toolkit/connectivity.py`、`jlu_toolkit/campus.py`；选课、缴费和图书馆入口由浏览器打开 |
| 更新查询与下载链接 | GitHub API、发布页面及下载域名的 HTTPS 地址 | `jlu_toolkit/update_check.py`、`packages/core/src/update/index.ts` |

认证传输和匿名请求都在调用 `host.http.request` 前拒绝明文目标。学校旧式 HTTP 重定向沿用 HTTPS 改写规则。调试宿主显式配置 `simulatorBase` 后，可将学校 HTTPS 请求映射到指定端口及路径前缀的 `http://127.0.0.1` 模拟器。旧版桌面和 Android 的本地 UI 服务仅用于历史实现。
