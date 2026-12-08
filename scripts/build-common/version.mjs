import { readFileSync } from 'node:fs';

export function coreDefine() {
  const { version } = JSON.parse(readFileSync(new URL('../../packages/core/package.json', import.meta.url), 'utf8'));
  return { __SUPERJLU_RELEASE_VERSION__: JSON.stringify(process.env.RELEASE_VERSION || version) };
}
