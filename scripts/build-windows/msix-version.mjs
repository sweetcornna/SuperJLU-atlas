import { pathToFileURL } from 'node:url';

export function msixVersion(version) {
  const parts = /^v?(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)(?:\.(\d+))?)?$/.exec(version);
  if (!parts) throw new Error('Windows MSIX 版本须为 X.Y.Z 或 X.Y.Z-alpha、beta、rc（可带 .N）');
  const [, major, minor, patch, stage, sequence = '0'] = parts;
  const offset = { alpha: 0, beta: 10000, rc: 20000 };
  const revision = stage === undefined ? 65535 : offset[stage] + Number(sequence);
  const base = [major, minor, patch].map(Number);
  if (base[0] === 0 || base.some(part => part > 65535) ||
      Number(sequence) > 9999) {
    throw new Error('Windows MSIX 版本超出可用范围');
  }
  return [...base, revision].join('.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(msixVersion(process.argv[2]));
}
