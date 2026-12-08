#!/usr/bin/env node
// npm test：单元测试（两个时区各跑一遍，确认逻辑只依赖 Asia/Shanghai 固定偏移）→ 生产构建（含体积预算）→ e2e。
// 跨平台：不用 shell 的 TZ=… 语法，直接给子进程传环境变量。
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const UI = join(dirname(fileURLToPath(import.meta.url)), '..');
const only = process.argv[2]; // unit | e2e | 空=全部
const run = (args, env = {}) => {
  const label = Object.entries(env).map(([k, v]) => k + '=' + v).join(' ');
  console.log(`\n▶ ${label ? label + ' ' : ''}node ${args.join(' ')}`);
  const r = spawnSync(process.execPath, args, { cwd: UI, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
if (only !== 'e2e') for (const TZ of ['Asia/Shanghai', 'America/Los_Angeles', 'UTC']) run(['--test', 'test/unit/*.test.ts'], { TZ });
if (only !== 'unit') {
  run(['scripts/build.mjs']);
  run(['--test', '--test-concurrency=2', 'test/e2e/*.test.mjs'], { TZ: 'America/Los_Angeles' });
}
