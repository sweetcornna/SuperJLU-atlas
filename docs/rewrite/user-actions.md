# 需要你（用户）亲自操作的事项

> 2026-12-09 进度：App Store Connect 记录已建（第 1 项）、Beta 联系人已填（第 3 项）、v2.0.0 已提交 Beta 审核；GitHub secrets 已写入（第 8 项，macOS Developer ID 与 Windows 证书除外）。仍待办：macOS 公证所需的 Developer ID 导出（API 只允许账号持有人创建）、Windows SignPath、签名备份、新版绩点文件。

按顺序做即可；做完任意一项告诉主 Agent。

## Apple
1. **App Store Connect 新建 App 记录**（API 不支持创建）：App Store Connect → 我的 App → "+" → 新建 App
   - 平台：iOS（之后可再加 macOS）；名称：建议 "SuperJLU Atlas"（若被占用换一个，告诉我）；主要语言：简体中文；
   - 套装 ID：选 **io.github.sweetcornna.superjlu**（已由我注册）；SKU：superjlu-atlas；用户访问权限：完全访问。
2. 确认 Apple Developer Program 许可协议为最新（App Store Connect 首页若有黄色横幅要求同意协议，请同意）。TestFlight 免费分发**不需要**付费 App 协议、税务和银行信息；以后若要上架付费功能才需要。
3. 提供 Beta 测试联系邮箱与审核联系人（姓名、电话、邮箱），用于 TestFlight 外部测试信息页（docs/testflight/beta-metadata.md）。
4. 我把 Beta 审核材料整理好后会请你确认，再提交审核。

## Windows（免费路径）
5. 注册 Microsoft Partner Center 个人开发者账号（免费）：https://storedeveloper.microsoft.com ，完成后在"应用和游戏"里保留名称 "SuperJLU Atlas"，把 Package/Identity Name、Publisher 和 Publisher display name 告诉我（MSIX 清单要用）。
6. 申请 SignPath Foundation 开源免费代码签名：https://signpath.org/apply （项目地址填 https://github.com/sweetcornna/SuperJLU-atlas ）。批下来之前，GitHub 上的 exe 只附 sha256。

## Android
7. **备份 Android 正式签名**：`~/.superjlu-signing/android/superjlu-release.jks` 与同目录 `keystore.env`（含密码）。丢失后将永远无法给已安装用户发更新。建议存到密码管理器或加密 U 盘。证书 SHA-256：40:3C:18:DD:36:10:C7:07:1F:28:B4:A7:69:CE:59:DC:19:67:4E:5B:C8:18:B6:6E:22:F5:3B:9D:30:DB:A4:D9。
7b. **备份 Apple Distribution 证书私钥**：我已用 API 创建 "Apple Distribution" 证书（有效期至 2027-12-08）并导入登录钥匙串，私钥与 p12（含随机口令）在 `~/.superjlu-signing/apple/`（目录 700、文件 600）。同样建议备份；丢失只需吊销重建，不影响已发版本。
8. 同意我把 keystore（base64）与密码写入 GitHub 仓库 Actions secrets（只在 CI 签名时使用）。Apple API Key、Developer ID 与 Apple Distribution 证书（p12）同理。

> iOS 小组件与 App 之间改用"钥匙串共享"访问组传数据，**不需要**你在开发者后台创建 App Group。

## 绩点
9. 提供吉大**新版**绩点换算的官方文件或截图（换算表、等级制对应、重修规则、从哪一级开始适用）。我检索公开网页只找到 2016 年版（校教字〔2016〕110 号），附表原文也没取到；新旧两套规则都会做，未核实的会在界面标"未核实"。

## 其它
10. 本机钥匙串里有一条 service=jlu-toolkit、account=storage-key 的条目，是我跑 v1 测试套件时误建的（创建时间 2026-12-08 06:11 UTC，本机没有 ~/.config/jlu-toolkit 数据目录）。同意的话我删掉它。
