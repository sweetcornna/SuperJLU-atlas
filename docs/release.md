# SuperJLU Atlas 发布手册

## 构建与发布

- Atlas CI 在 push、PR 及手动运行时验证核心、前端、五端外壳、旧版 Python 和小程序。Windows 与 Linux 的原有测试步骤由统一 CI 调用。小程序任务从当前核心重建 JS，并逐字节比对仓库内的两个包。
- 在 Actions 的 **Atlas Release** 选择分支并勾选 **dry_run**。五端各自构建正式资源并打包，汇总任务校验所有文件的 SHA-256。运行结束后下载 `atlas-release-dry-run`，其中包括安装包、iOS 未签名 App 与 Widget 归档、中文下载表及 `SHA256SUMS`。
- 正式发布从有完整前端的提交推送 `v2.0.0` 形式的标签。三个数字后可加预发布后缀，例如 `v2.0.0-beta.1`。手动补发时，在 Actions 中选择已有标签并取消 **dry_run**。打标签前让 `apps/linux/meson.build` 的版本和标签的数字部分对齐。
- 正式构建的下载表记录五端产物的字节数和 SHA-256。GitHub Release 提供四端安装包及对应的 `SHA256SUMS`。签名验证通过的 iOS IPA 在 GitHub Release 发布成功后上传 TestFlight。
- 旧版的 `build-windows.yml`、`release-android.yml`、`release-windows.yml` 已撤下，避免标签同时打出 v1 安装包。`tests.yml` 和 `wechat-tests.yml` 合入 Atlas CI。Python 测试沿用冻结的锁文件，禁用真实钥匙串，X1 用合成响应复现，并作为预期失败运行。

```sh
gh workflow run ci.yml -R sweetcornna/SuperJLU-atlas --ref rewrite/v2
gh workflow run release.yml -R sweetcornna/SuperJLU-atlas --ref rewrite/v2 -f dry_run=true
gh workflow run bench-windows-v1.yml -R sweetcornna/SuperJLU-atlas --ref rewrite/v2
```

GitHub 首次手动触发要先登记工作流。新入口合入默认分支后可直接在 Actions 选择运行分支。

| 平台 | 产物 |
| --- | --- |
| Windows x64 | 便携 EXE、MSIX |
| Linux x64 | deb、rpm、AppImage、Flatpak |
| macOS | 通用 DMG（包含 arm64 和 x86_64） |
| Android | APK |
| iOS | App Store 签名 IPA，通过 TestFlight 分发。试跑生成未签名的 `.xcarchive.zip`。 |

下载表由 `scripts/release/release-notes.mjs` 生成，包含原作者署名、原仓库、非吉林大学官方应用声明、iOS TestFlight 公开测试链接（默认 `https://testflight.apple.com/join/6uMPNnpf`，可通过 Actions Variable `TESTFLIGHT_PUBLIC_LINK` 覆盖）、校验方法和已知限制。可在 Linux 上执行 `sha256sum -c SHA256SUMS`，或在 macOS 上执行 `shasum -a 256 -c SHA256SUMS`。Windows 可用 `Get-FileHash -Algorithm SHA256 .\superjlu.exe` 与表中的值核对。未签名的 Windows 便携 EXE 可能触发 SmartScreen 提示。

## 签名凭据

| 平台 | Secrets | 用途 |
| --- | --- | --- |
| Apple 通用 | `APPLE_TEAM_ID`、`ASC_KEY_ID`、`ASC_ISSUER_ID`、`ASC_KEY_P8_BASE64` | 团队 ID 用于选择签名。ASC 团队 API Key 用于 iOS 描述文件、上传和 TestFlight API，以及 macOS 公证。 |
| macOS | `MACOS_DEVELOPER_ID_P12_BASE64`、`MACOS_DEVELOPER_ID_P12_PASSWORD` | Developer ID Application 证书及其私钥，用于签应用、内置 CLI 和 DMG。公证另外需要 ASC API Key。 |
| iOS | `IOS_APPLE_DISTRIBUTION_P12_BASE64`、`IOS_APPLE_DISTRIBUTION_P12_PASSWORD` | Apple Distribution 证书及私钥，用于手动签名归档和导出。 |
| Android | `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD` | APK 签名。证书 SHA-256 固定为 `40:3C:18:DD:36:10:C7:07:1F:28:B4:A7:69:CE:59:DC:19:67:4E:5B:C8:18:B6:6E:22:F5:3B:9D:30:DB:A4:D9`。 |
| Windows（可选） | `WINDOWS_SIGN_PFX_BASE64`、`WINDOWS_SIGN_PFX_PASSWORD`、`WINDOWS_SIGN_PUBLISHER` | 当前使用 SignTool 签 exe 和 MSIX。Publisher 必须与证书 Subject 一致。可在 Windows 任务切换至 SignPath Action，届时使用 `WINDOWS_SIGNPATH_*` 保存凭据。 |

缺少对应 P12 时，Apple 任务生成未签名构建。配置 P12 时，同一任务也需要 Apple 通用凭据。Windows 和 Android 的未签名状态会写入下载表。Windows 未签名 MSIX 无法按常规流程安装。Android 未签名 APK 用于校验和验包，安装前需要签名。

签名和公证分别由 `apps/apple/scripts/release-ios.sh` 与 `apps/apple/scripts/release-macos.sh` 负责。CI 的 iOS 归档与导出使用手动签名和同一张 Apple Distribution 证书。App Store Connect 按证书指纹和目标查找 App、Widget 各自的 App Store 描述文件，缺失时才创建。Xcode 使用两个明确指定的描述文件 UUID。

Apple 团队需在 App Store Connect 建好 `io.github.sweetcornna.superjlu` 应用，注册 iOS App 与 `io.github.sweetcornna.superjlu.widget` 的标识，按发版提交中的 App 与 Widget 权限文件启用所需能力。团队 API Key 须能管理签名配置、上传和 TestFlight。 [Apple App Store 描述文件](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/)

本机演练可通过 `ASC_KEY_PATH` 和 `APPLE_SIGNING_P12_PATH` 直接引用凭据文件。导出只需运行 `bash scripts/release/apple.sh ios <输出目录>`。环境需提供 `APPLE_TEAM_ID`、`ASC_KEY_ID`、`ASC_ISSUER_ID`、`APPLE_SIGNING_P12_PASSWORD`、`RELEASE_VERSION`、`APPLE_VERSION` 和 `APPLE_BUILD_NUMBER`。临时钥匙串是签名期间唯一的用户搜索项，脚本退出时恢复原列表。

## TestFlight 和人工审核

上传前，由发布维护者按本次 App 的实际情况在 GitHub Actions Variables 填写 `ASC_USES_NON_EXEMPT_ENCRYPTION`（`true` 或 `false`）。为 `true` 时另填 Apple 已核准的 `ASC_ENCRYPTION_DECLARATION_ID`。 [Apple 出口合规说明](https://developer.apple.com/documentation/appstoreconnectapi/app-encryption-declarations)

导出会保留 `GITHUB_RUN_NUMBER` 作为构建号。上传任务使用 iOS 构建任务验证过的同一份 IPA。Apple 处理完该版本和构建号后，任务会填写出口合规、加入外部组 **Public Beta** 并启用公开链接。若上传后配置失败，可重跑失败任务接着处理同一构建。 [Apple 构建上传说明](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/)

审核前，在 App Store Connect 填好 Beta 审核联系信息、测试说明和演示模式入口。把日志中的构建 ID 交给有权限的维护者，确认后在本机执行下列命令。公开链接在 Apple 允许外部测试后可用。

```sh
node scripts/release/submit-beta-review.mjs --submit '<构建 ID>'
```

## Windows 同机基线

手动运行 **Windows v1 vs Atlas benchmark** 后下载 `windows-v1-vs-atlas`。JSON 保存每版五次进程启动、三个工作集采样点和中位数。v1 到本机 8765 的 SuperJLU HTTP 响应为止，Atlas 读取原生 `ui.ready` 打点。内存统计主进程与子进程的工作集，共享页可能重复计入。每次启动使用独立的旧版配置和 Atlas WebView2 用户目录。

v1 冻结入口没有关闭浏览器的选项。基线用 Python `webbrowser` 的 `BROWSER` 环境变量替换浏览器为写标记的小命令。每轮记录替代命令是否实际执行。
