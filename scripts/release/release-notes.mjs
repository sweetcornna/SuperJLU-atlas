import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const platforms = [
  ['macOS', ['.dmg'], 'MACOS_STATUS'],
  ['Windows x64', ['.exe', '.msix'], 'WINDOWS_STATUS'],
  ['Linux x64', ['.deb', '.rpm', '.AppImage'], null],
  ['Android', ['.apk'], 'ANDROID_STATUS'],
];

export async function writeRelease(directory, notes, env) {
  const { GITHUB_REPOSITORY: repo, GITHUB_REF_NAME: tag, IOS_STATUS: ios } = env;
  const files = (await readdir(directory)).sort();
  const base = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;
  const rows = [];
  const checksums = [];

  for (const [platform, extensions, statusKey] of platforms) {
    for (const extension of extensions) {
      const matches = files.filter((file) => file.endsWith(extension));
      if (matches.length !== 1) throw new Error(`${platform} 必须有且只有一个 ${extension} 产物`);
      const [file] = matches;
      const bytes = await readFile(join(directory, file));
      const digest = createHash('sha256').update(bytes).digest('hex');
      const status = statusKey ? env[statusKey] : '请核对 SHA-256';
      checksums.push(`${digest}  ${file}`);
      rows.push(`| ${platform} | [${file}](${base}/${encodeURIComponent(file)}) | ${bytes.length} | \`${digest}\` | ${status} |`);
    }
  }
  rows.push(`| iOS | TestFlight · Public Beta | — | — | ${ios} |`);
  await writeFile(join(directory, 'SHA256SUMS'), checksums.sort().join('\n') + '\n');
  await writeFile(notes, `# SuperJLU Atlas ${tag}

## 下载

| 平台 | 安装包 | 字节 | SHA-256 | 发布状态 |
| --- | --- | ---: | --- | --- |
${rows.join('\n')}

Linux AppImage 使用系统自带的 GTK 4 和 WebKitGTK 6.0。

## 校验下载

下载 [SHA256SUMS](${base}/SHA256SUMS)，与安装包放在同一目录。

- Linux 全量校验 · \`sha256sum -c SHA256SUMS\`
- macOS 全量校验 · \`shasum -a 256 -c SHA256SUMS\`
- Windows 单文件校验 · \`Get-FileHash -Algorithm SHA256 .\\superjlu.exe\`

只下载一个安装包时，计算该文件的 SHA-256，并与下载表中的对应值逐字核对。
`);
  console.log(rows.join('\n'));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await writeRelease(process.argv[2], process.argv[3], process.env);
}
