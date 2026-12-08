import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const requireUi = createRequire(new URL('../../../packages/ui/package.json', import.meta.url));
const { build } = requireUi('esbuild');
const bundled = await build({
  entryPoints: [new URL('../../../scripts/build-android/bridge.ts', import.meta.url).pathname],
  bundle: true, write: false, format: 'esm', loader: { '.css': 'empty' },
});
const { createHost } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

test('Android clearAll expires before a missing native port arrives', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  const host = await createHost('android', () => {});
  let outcome;
  void host.store.clearAll().then(() => { outcome = 'cleared'; }, error => { outcome = error.code; });
  t.mock.timers.tick(30_000);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(outcome, 'timeout');
  const messages = [];
  const port = new EventTarget();
  port.postMessage = message => messages.push(JSON.parse(message));
  window.dispatchEvent(Object.assign(new Event('message'), { data: 'superjlu:port', ports: [port] }));
  await Promise.resolve();
  assert.deepEqual(messages, []);
});
