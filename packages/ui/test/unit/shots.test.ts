// 截图目录的体积规矩（FE-R4）：docs/rewrite/shots 只放有损压缩的 WebP，每张 ≤ 80 KB，整个目录 < 3 MB；
// final/ 覆盖 iPhone 15 / Pixel 8 / macOS / Windows × 浅 / 深 × 9 个状态（scripts/shots.mjs 产出）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { UI } from '../../scripts/build.mjs';

const SHOTS = join(UI, '../../docs/rewrite/shots');
const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));

test('docs/rewrite/shots：全部是 WebP、每张 ≤ 80 KB、合计 < 3 MB', () => {
  const all = files(SHOTS);
  assert.ok(all.length > 0);
  let total = 0;
  for (const f of all) {
    const head = readFileSync(f).subarray(0, 12);
    assert.ok(f.endsWith('.webp') && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP', f + ' 不是 WebP');
    const size = statSync(f).size;
    assert.ok(size <= 80 * 1024, `${f} ${(size / 1024).toFixed(1)} KB > 80 KB`);
    total += size;
  }
  assert.ok(total < 3 * 1024 * 1024, `合计 ${(total / 1024 / 1024).toFixed(2)} MB`);
});

test('final/：四种设备 × 浅深 × 9 个状态齐全，外加 200% 文字两张', () => {
  const have = new Set(readdirSync(join(SHOTS, 'final')));
  const missing: string[] = [];
  for (const d of ['iphone15', 'pixel8', 'macos', 'windows']) for (const t of ['light', 'dark'])
    for (const s of ['schedule', 'sheet', 'grades', 'exams', 'academic', 'rooms', 'notices', 'more', 'login']) if (!have.has(`${d}-${t}-${s}.webp`)) missing.push(`${d}-${t}-${s}`);
  for (const s of ['schedule', 'grades']) if (!have.has(`iphone15-light-text200-${s}.webp`)) missing.push('text200-' + s);
  assert.deepEqual(missing, []);
});
