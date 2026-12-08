import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function coreDefine() {
  const { version } = JSON.parse(readFileSync(new URL('../../packages/core/package.json', import.meta.url), 'utf8'));
  return { __SUPERJLU_RELEASE_VERSION__: JSON.stringify(process.env.RELEASE_VERSION || version) };
}

// 发布标签的唯一语法（五端共用，release.yml 的 version 作业先用它校验）：X.Y.Z 或 X.Y.Z-alpha|beta|rc[.N]，
// X ≥ 1，各段 ≤ 65535，N ≤ 9999（缺省视为 0）。各端版本都从这里派生，避免"公共校验放行、某一端构建才拒绝"或各端换算不一致：
//  - Windows MSIX 第四段：alpha 0+N、beta 10000+N、rc 20000+N、正式 65535（scripts/build-windows/msix-version.mjs）
//  - Debian / RPM：X.Y.Z~stage.N（~ 使预发布排在正式版之前）
//  - Apple MARKETING_VERSION：X.Y.Z（构建号另由 CI 运行号给出）；Android versionName 用原标签、versionCode 用 CI 运行号
const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)(?:\.(\d+))?)?$/;
export function parseRelease(tag) {
  const parts = RELEASE.exec(String(tag));
  if (!parts) throw new Error(`发布标签须为 X.Y.Z 或 X.Y.Z-alpha、beta、rc（可带 .N）：${tag}`);
  const [, a, b, c, stage, n] = parts;
  const base = [a, b, c].map(Number), sequence = n === undefined ? 0 : Number(n);
  if (base[0] === 0 || base.some(part => part > 65535) || sequence > 9999 || [a, b, c, n].some(s => s && s.length > 1 && s[0] === '0')) {
    throw new Error(`发布标签超出可用范围：${tag}`);
  }
  const version = String(tag).replace(/^v/, '');
  return {
    version, base: base.join('.'), stage: stage ?? null, sequence,
    deb: version.replace('-', '~'),
    msix: [...base, stage === undefined ? 65535 : { alpha: 0, beta: 10000, rc: 20000 }[stage] + sequence].join('.'),
  };
}

// CLI：node scripts/build-common/version.mjs <tag> → 输出 GITHUB_OUTPUT 行；非法标签以非零退出
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const r = parseRelease(process.argv[2]);
    console.log(`version=${r.version}\napple_version=${r.base}\ndeb_version=${r.deb}\nmsix_version=${r.msix}`);
  } catch (e) { console.error('::error::' + e.message); process.exit(1); }
}
