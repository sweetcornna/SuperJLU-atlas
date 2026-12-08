# SuperJLU Atlas 发布手册

## 构建与发布

- Atlas CI 在 push、PR 及手动运行时验证核心、前端、五端外壳、旧版 Python 和小程序。Windows 与 Linux 的原有测试步骤由统一 CI 调用。
- 在 Actions 的 **Atlas Release** 选择分支并勾选 **dry_run**。五端构建和打包会实际运行。它们各自重建共享前端，因此全程无需上传中间产物。日志记录各包大小和构建耗时。前端尚未合入时，外壳使用自己的占位页。
- 正式发布从有完整前端的提交推送 `v2.0.0` 形式的标签。三个数字后可加预发布后缀，例如 `v2.0.0-beta.1`。手动补发时，在 Actions 中选择已有标签并取消 **dry_run**。打标签前让 `apps/linux/meson.build` 的版本和标签的数字部分对齐。
- 正式构建把共享核心和 UI 传给五个原生构建任务。四端安装包汇总后生成下载说明和 `SHA256SUMS`。GitHub Release 发布成功后，符合凭据条件的 iOS 归档才上传 TestFlight。
- 旧版的 `build-windows.yml`、`release-android.yml`、`release-windows.yml` 已撤下，避免标签同时打出 v1 安装包。`tests.yml` 和 `wechat-tests.yml` 合入 Atlas CI。Python 测试沿用冻结的锁文件，禁用真实钥匙串，X1 用合成响应复现，并作为预期失败运行。

```sh
gh workflow run ci.yml -R sweetcornna/SuperJLU-atlas --ref rewrite/v2
gh workflow run release.yml -R sweetcornna/SuperJLU-atlas --ref rewrite/v2 -f dry_run=true
gh workflow run bench-windows-v1.yml -R sweetcornna/SuperJLU-atlas --ref rewrite/v2
```

GitHub 首次手动触发要先登记工作流。新入口合入默认分支后可直接在 Actions 选择运行分支。

## 签名凭据

| 平台 | Secrets | 用途 |
| --- | --- | --- |
| Apple 通用 | `APPLE_TEAM_ID`、`ASC_KEY_ID`、`ASC_ISSUER_ID`、`ASC_KEY_P8_BASE64` | 团队 ID 用于 iOS 自动签名。ASC 团队 API Key 用于 iOS 签名、上传和 TestFlight API，以及 macOS 公证。 |
| macOS | `MACOS_DEVELOPER_ID_P12_BASE64`、`MACOS_DEVELOPER_ID_P12_PASSWORD` | Developer ID Application 证书及其私钥，用于签应用、内置 CLI 和 DMG。公证另外需要 ASC API Key。 |
| iOS | `IOS_APPLE_DEVELOPMENT_P12_BASE64`、`IOS_APPLE_DEVELOPMENT_P12_PASSWORD` | Apple Development 证书及私钥，用于在临时钥匙串签名归档。导出使用团队的 Xcode 自动签名及云端分发证书。 |
| Android | `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD` | APK 签名。证书 SHA-256 固定为 `40:3C:18:DD:36:10:C7:07:1F:28:B4:A7:69:CE:59:DC:19:67:4E:5B:C8:18:B6:6E:22:F5:3B:9D:30:DB:A4:D9`。 |
| Windows（可选） | `WINDOWS_SIGN_PFX_BASE64`、`WINDOWS_SIGN_PFX_PASSWORD`、`WINDOWS_SIGN_PUBLISHER` | 当前使用 SignTool 签 exe 和 MSIX。Publisher 必须与证书 Subject 一致。可在 Windows 任务切换至 SignPath Action，届时使用 `WINDOWS_SIGNPATH_*` 保存凭据。 |

整组凭据缺失时仍生成各端构建。发布说明标明 Windows 或 Android 未签名，macOS 会区分未签名与签名后未公证。iOS 无签名归档保留在构建当次的 runner。Windows 未签名 MSIX 无法按常规签名包方式安装。Android 未签名 APK 用于校验和验包，安装前需要签名。

从工作区之外的本机文件导入。文本值和口令文件各存一行，二进制文件使用 Base64 单行编码。

```sh
repo=sweetcornna/SuperJLU-atlas
keys=/path/to/local/release-credentials

file_secret() {
  tr -d '\r\n' < "$2" | gh secret set "$1" --repo "$repo"
}
binary_secret() {
  base64 < "$2" | tr -d '\r\n' | gh secret set "$1" --repo "$repo"
}

file_secret APPLE_TEAM_ID "$keys/apple-team-id"
file_secret ASC_KEY_ID "$keys/asc-key-id"
file_secret ASC_ISSUER_ID "$keys/asc-issuer-id"
binary_secret ASC_KEY_P8_BASE64 "$keys/AuthKey.p8"
binary_secret MACOS_DEVELOPER_ID_P12_BASE64 "$keys/DeveloperID.p12"
file_secret MACOS_DEVELOPER_ID_P12_PASSWORD "$keys/macos-p12-password"
binary_secret IOS_APPLE_DEVELOPMENT_P12_BASE64 "$keys/AppleDevelopment.p12"
file_secret IOS_APPLE_DEVELOPMENT_P12_PASSWORD "$keys/ios-p12-password"
binary_secret ANDROID_KEYSTORE_BASE64 "$keys/android.keystore"
file_secret ANDROID_KEYSTORE_PASSWORD "$keys/android-keystore-password"
file_secret ANDROID_KEY_ALIAS "$keys/android-key-alias"
file_secret ANDROID_KEY_PASSWORD "$keys/android-key-password"
binary_secret WINDOWS_SIGN_PFX_BASE64 "$keys/windows.pfx"
file_secret WINDOWS_SIGN_PFX_PASSWORD "$keys/windows-pfx-password"
file_secret WINDOWS_SIGN_PUBLISHER "$keys/windows-publisher"
```

Apple 团队需在 App Store Connect 建好 `io.github.sweetcornna.superjlu` 应用，注册 iOS App 与 `io.github.sweetcornna.superjlu.widget` 的标识，配置 App Group `group.io.github.sweetcornna.superjlu`。团队 API Key 须能管理签名配置、上传和 TestFlight。Apple Development 证书需有私钥。开启分发证书的相应权限。 [Apple 云端签名证书](https://developer.apple.com/help/account/certificates/cloud-managed-certificates)

## TestFlight 和人工审核

上传前，由发布维护者按本次 App 的实际情况在 GitHub Actions Variables 填写 `ASC_USES_NON_EXEMPT_ENCRYPTION`（`true` 或 `false`）。为 `true` 时另填 Apple 已核准的 `ASC_ENCRYPTION_DECLARATION_ID`。 [Apple 出口合规说明](https://developer.apple.com/documentation/appstoreconnectapi/app-encryption-declarations)

导出会保留 `GITHUB_RUN_NUMBER` 作为构建号。上传任务等待 Apple 将这个版本和构建号处理为可用，然后填写出口合规、加入外部组 **Public Beta** 并启用公开链接。若上传后配置失败，可重跑失败任务接着处理同一构建。

审核前，在 App Store Connect 填好 Beta 审核联系信息、测试说明和演示模式入口。把日志中的构建 ID 交给有权限的维护者，确认后在本机执行下列命令。公开链接在 Apple 允许外部测试后可用。

```sh
export ASC_KEY_ID="$(cat "$keys/asc-key-id")"
export ASC_ISSUER_ID="$(cat "$keys/asc-issuer-id")"
export ASC_KEY_P8_BASE64="$(base64 < "$keys/AuthKey.p8" | tr -d '\r\n')"
node scripts/release/submit-beta-review.mjs --submit '<构建 ID>'
```

## Windows 同机基线

手动运行 **Windows v1 vs Atlas benchmark** 后下载 `windows-v1-vs-atlas`。JSON 保存每版五次进程启动、三个工作集采样点和中位数。v1 到本机 8765 的 SuperJLU HTTP 响应为止，Atlas 读取原生 `ui.ready` 打点。内存统计主进程与子进程的工作集，共享页可能重复计入。每次启动使用独立的旧版配置和 Atlas WebView2 用户目录。

v1 冻结入口没有关闭浏览器的选项。基线用 Python `webbrowser` 的 `BROWSER` 环境变量替换浏览器为写标记的小命令。每轮记录替代命令是否实际执行。Atlas 尚无正式 UI 时，JSON 标作 `placeholder`。

## 当前集成项

当前 Linux JavaScriptCore 命令行宿主运行真实核心时缺少 `TextDecoder`。`superjlu --version` 已在发布试跑复现。发布打包验证 AppImage 中的可执行文件和 deb 一致，原有 Linux CI 继续用外壳自测资源运行命令行和 MCP。正式发行前由 Linux 外壳集成真实核心并完成命令行验收。
