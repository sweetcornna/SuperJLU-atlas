import { pathToFileURL } from 'node:url';

export function msixVersion(version) {
  const parts = /^v?(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(version);
  if (!parts) throw new Error('Windows MSIX 版本须为 X.Y.Z 或 X.Y.Z-beta.N');
  const [, major, minor, patch, beta] = parts;
  const revision = beta === undefined ? 65535 : Number(beta);
  const base = [major, minor, patch].map(Number);
  if (base[0] === 0 || base.some(part => part > 65535) ||
      (beta !== undefined && (revision < 1 || revision >= 65535))) {
    throw new Error('Windows MSIX 版本超出可用范围');
  }
  return [...base, revision].join('.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(msixVersion(process.argv[2]));
}
