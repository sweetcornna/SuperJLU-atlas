import { build } from 'esbuild';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { coreEntry, DIST, options, printReport, sizeReport, writeHtml } from '../../packages/ui/scripts/build.mjs';
import { guard } from '../build-common/guard.mjs';

const debug = process.argv[2] === 'debug';
const config = options({ core: 'real' });
config.define.__SJ_DEV__ = String(debug);
config.plugins.unshift(guard({
  name: 'superjlu-linux',
  setup(builder) {
    builder.onResolve({ filter: /^#core$/ }, () => ({ path: 'core', namespace: 'linux' }));
    builder.onLoad({ filter: /^core$/, namespace: 'linux' }, () => ({
      resolveDir: process.cwd(),
      contents: `
        import { createSuperJLU as create } from ${JSON.stringify(coreEntry('real'))};
        import { widgetTheme, widgetStrings } from './packages/design/generated/tokens.ts';
        export * from ${JSON.stringify(coreEntry('real'))};
        export function createSuperJLU(host, opts) {
          // A Linux tray consumes the same snapshot as a native widget.
          const info = async () => {
            const value = await host.info();
            return { ...value, capabilities: [...value.capabilities, 'widgets'] };
          };
          return create({ ...host, info }, {
            ...opts, widgetStyle: { theme: widgetTheme, strings: widgetStrings },
            ${debug ? 'simulatorBase: globalThis.__sjSimulatorBase,' : ''}
          });
        }`,
    }));
    if (!debug) {
      builder.onResolve({ filter: /^\.\/mock\.ts$/ }, () => ({ path: 'mock', namespace: 'linux' }));
      builder.onLoad({ filter: /^mock$/, namespace: 'linux' }, () => ({
        contents: `export function createMockHost() { throw new Error('未连接 SuperJLU Linux 外壳'); }`,
      }));
    }
  },
}));

rmSync(DIST, { recursive: true, force: true });
writeHtml();
const result = await build(config);
console.log(printReport(sizeReport(result.metafile)));
