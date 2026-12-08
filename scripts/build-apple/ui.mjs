import { build } from 'esbuild';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { coreEntry, options, writeHtml } from '../../packages/ui/scripts/build.mjs';
import { guard } from '../build-common/guard.mjs';

const [outdir, configuration] = process.argv.slice(2);
const debug = configuration === 'Debug';
const config = options({ core: 'real' });
const core = coreEntry('real');
const apple = {
  name: 'apple-host',
  setup(builder) {
    builder.onResolve({ filter: /^\.\/mock\.ts$/ }, () => ({ path: 'native-only', namespace: 'apple' }));
    builder.onLoad({ filter: /^native-only$/, namespace: 'apple' }, () => ({
      contents: "export function createMockHost() { throw new Error('Apple host unavailable'); }",
    }));
    if (!debug) return;
    builder.onResolve({ filter: /^#core$/ }, () => ({ path: 'debug-core', namespace: 'apple' }));
    builder.onLoad({ filter: /^debug-core$/, namespace: 'apple' }, () => ({
      contents: `
        export * from ${JSON.stringify(core)};
        import { createSuperJLU as create } from ${JSON.stringify(core)};
        export function createSuperJLU(host, options) {
          const simulatorBase = globalThis.__appleSchoolSimulator;
          return create(host, simulatorBase ? { ...options, simulatorBase } : options);
        }`,
      resolveDir: process.cwd(),
    }));
  },
};
await rm(outdir, { recursive: true, force: true });
const result = await build({ ...config, outdir, define: { ...config.define, __SJ_DEV__: String(debug) },
  plugins: [guard(apple), ...config.plugins] });
await mkdir(outdir, { recursive: true });
await writeFile(join(outdir, 'index.html'), writeHtml());
console.log(`Apple UI with real core: ${Object.values(result.metafile.outputs).reduce((sum, file) => sum + file.bytes, 0)} B (JS + CSS)`);
