# TestFlight 外部测试元数据（提交 Beta 审核前需用户确认）

## Beta App 描述（中文）
SuperJLU Atlas 是吉林大学本科生的课表、成绩、考试与校园通知工具：按周查看课表与下一节课、计算多种口径的加权成绩与绩点（支持新旧绩点规则切换）、查看学业完成进度与考试倒计时、查询空教室、汇总学校 OA 与学院通知，并提供桌面小组件。所有数据只在你的设备与学校服务器之间传输，本地加密保存。本应用为学生自发开发的开源项目，非吉林大学官方应用。

## 测试重点（What to Test）
1. 使用吉大统一身份认证登录（需微信验证码），或在登录页选择"演示模式"。
2. 课表翻周、添加自定义课程、桌面/锁屏小组件是否按时更新。
3. 成绩页切换计算方案与绩点规则，结果是否与教务一致。
4. 空教室查询、通知搜索与订阅。
5. 深色模式、动态字体与 VoiceOver 下的可用性。

## 反馈邮箱
已在 App Store Connect 填写（2026-12-09，不写入仓库）。

## 隐私政策 URL
https://github.com/sweetcornna/SuperJLU-atlas/blob/main/docs/privacy.md

## Beta 审核说明（Review Notes，提供给 Apple 审核员）
This app is an unofficial, open-source student tool for Jilin University (JLU) undergraduates. It is NOT affiliated with or endorsed by Jilin University.

Signing in requires a real JLU unified-identity account plus a one-time code sent to the student's WeChat by the university, so we cannot provide a reviewer account. Please use **Demo Mode**: on the sign-in screen tap "演示模式 / Demo Mode". Demo Mode loads built-in sample data (timetable, grades, exams, notices) entirely offline, and every feature can be exercised there, including home-screen and lock-screen widgets.

The app collects no personal data, has no backend server, analytics or ads. Credentials are stored only in the iOS Keychain and are sent only to the university's own servers over HTTPS.

## 登录信息
不需要（演示模式），见上。

## 联系人（Beta 审核联系信息，需用户填写）
- 已在 App Store Connect 填写（2026-12-09，不写入仓库）。

## 出口合规
仅使用操作系统提供的标准加密（HTTPS、钥匙串、CryptoKit AES-GCM 本地存储），Info.plist 设置 ITSAppUsesNonExemptEncryption = NO。
