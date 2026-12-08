import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { guard } from './guard.mjs';

const { build } = createRequire(new URL('../../packages/ui/package.json', import.meta.url))('esbuild');
const run = filters => build({
  stdin: { contents: "import x from './a.ts'; console.log(x)", resolveDir: '.' },
  bundle: true, write: false, logLevel: 'silent',
  plugins: [guard({ name: 'host', setup(b) {
    for (const filter of filters) b.onResolve({ filter }, () => ({ path: 'x', namespace: 'n' }));
    b.onLoad({ filter: /.*/, namespace: 'n' }, () => ({ contents: 'export default 1' }));
  } })],
});

test('覆盖规则全部命中时构建通过', async () => {
  await run([/^\.\/a\.ts$/]);
});

test('覆盖规则 0 命中时构建失败（说明符改名不会静默带上错误模块）', async () => {
  await assert.rejects(run([/^\.\/a\.ts$/, /^\.\/renamed\.ts$/]), /覆盖规则 0 命中.*renamed/);
});
