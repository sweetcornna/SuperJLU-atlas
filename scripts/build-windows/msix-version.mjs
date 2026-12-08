import { pathToFileURL } from 'node:url';
import { parseRelease } from '../build-common/version.mjs';

// 语法与换算见 scripts/build-common/version.mjs（五端共用的发布标签校验）
export function msixVersion(version) {
  return parseRelease(version).msix;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(msixVersion(process.argv[2]));
}
