import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

test('Apple bundles stay in caller-supplied directories', async () => {
  const out = await mkdtemp(join(tmpdir(), 'apple-assets-'));
  const sharedHTML = 'packages/ui/dist/index.html';
  const previous = statSync(sharedHTML, { throwIfNoEntry: false });
  try {
    await Promise.all([
      exec(process.execPath, ['scripts/build-apple/ui.mjs', join(out, 'ui'), 'Release']),
      exec(process.execPath, ['scripts/build-apple/core.mjs', join(out, 'core.iife.js')]),
    ]);
    const html = await readFile(join(out, 'ui', 'index.html'), 'utf8');
    assert.match(html, /src="\.\/main\.js"/);
    assert.doesNotMatch(html, /<!--SPRITE-->/);
    const preloads = [...html.matchAll(/rel="modulepreload" href="([^"]+)"/g)];
    assert.ok(preloads.length > 0);
    await Promise.all(preloads.map(([, href]) => readFile(join(out, 'ui', href))));
    assert.match(await readFile(join(out, 'core.iife.js'), 'utf8'), /SuperJLUCore/);
    const current = statSync(sharedHTML, { throwIfNoEntry: false });
    assert.equal(current?.mtimeMs, previous?.mtimeMs);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
