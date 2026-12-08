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
