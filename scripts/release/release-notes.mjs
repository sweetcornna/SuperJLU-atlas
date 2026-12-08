import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const platforms = [
  ['macOS', ['.dmg'], 'MACOS_STATUS'],
  ['Windows x64', ['.exe', '.msix'], 'WINDOWS_STATUS'],
  ['Linux x64', ['.deb', '.rpm', '.AppImage', '.flatpak'], null],
  ['Android', ['.apk'], 'ANDROID_STATUS'],
  ['iOS', ['-iOS.ipa', '-iOS.xcarchive.zip'], 'IOS_STATUS'],
];

export async function writeRelease(directory, notes, env) {
  const { GITHUB_REPOSITORY: repo, GITHUB_REF_NAME: tag } = env;
  const dryRun = env.DRY_RUN === 'true';
  const files = (await readdir(directory)).sort();
  const base = dryRun ? '.' : `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;
  const download = (file) => `[${file}](${base}/${encodeURIComponent(file)})`;
  const rows = [];
  const checksums = [];

  for (const [platform, formats, statusKey] of platforms) {
    const ios = platform === 'iOS';
    const extensions = ios ? [files.some((file) => file.endsWith(formats[0])) ? formats[0] : formats[1]] : formats;
    if (ios && files.filter((file) => formats.some((format) => file.endsWith(format))).length !== 1) {
      throw new Error('iOS 必须有且只有一个 IPA 或未签名归档');
    }
    for (const extension of extensions) {
      const matches = files.filter((file) => file.endsWith(extension));
      if (matches.length !== 1) throw new Error(`${platform} 必须有且只有一个 ${extension} 产物`);
      const [file] = matches;
      const bytes = await readFile(join(directory, file));
      const digest = createHash('sha256').update(bytes).digest('hex');
      const status = statusKey ? env[statusKey] : '请核对 SHA-256';
      const asset = ios && !dryRun
        ? `${file}（${extension === '-iOS.ipa' ? 'TestFlight · Public Beta' : '构建归档'}）`
        : download(file);
      checksums.push(`${digest}  ${file}`);
      rows.push(`| ${platform} | ${asset} | ${bytes.length} | \`${digest}\` | ${status} |`);
    }
  }
  await writeFile(join(directory, 'SHA256SUMS'), checksums.sort().join('\n') + '\n');
  await writeFile(notes, `# SuperJLU Atlas ${tag}

SuperJLU Atlas 是非吉林大学官方应用，由社区维护。SuperJLU 原作者为 Runa-Asahi，原项目采用 MIT 许可证。 [原仓库](https://github.com/Runa-Asahi/SuperJLU)

## 下载

| 平台 | 安装包 | 字节 | SHA-256 | 发布状态 |
| --- | --- | ---: | --- | --- |
${rows.join('\n')}

## 校验下载

将 ${download('SHA256SUMS')} 与同一批安装包放在同一目录。

- Linux 全量校验 · \`sha256sum -c SHA256SUMS\`
- macOS 全量校验 · \`shasum -a 256 -c SHA256SUMS\`
- Windows 单文件校验 · \`Get-FileHash -Algorithm SHA256 .\\superjlu.exe\`

只下载一个安装包时，计算该文件的 SHA-256，并与下载表中的对应值逐字核对。

## 已知限制

- Windows 未签名的便携 EXE 可能触发 Microsoft Defender SmartScreen 提示。请先核对发布来源和 SHA-256。未签名的 MSIX 无法按常规流程安装。
- Linux AppImage 依赖系统的 GTK 4 和 WebKitGTK 6.0。Flatpak 依赖 Flathub 的 GNOME Platform 49。
- ${dryRun ? 'iOS 试跑产物是未签名归档，仅供构建验证。' : 'iOS 通过 TestFlight 分发。表中的字节数和 SHA-256 对应 CI 构建产物。GitHub Release 的 SHA256SUMS 对应页面可下载的附件。'}
- 目前支持本科生教务。
`);
  console.log(rows.join('\n'));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await writeRelease(process.argv[2], process.argv[3], process.env);
}
