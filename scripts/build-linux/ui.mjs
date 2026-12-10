import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { coreEntry, injectPreload, options, UI } from '../../packages/ui/scripts/build.mjs';
import { genIcons, ROOT as DESIGN } from '../../packages/design/scripts/gen.mjs';
import { guard } from '../build-common/guard.mjs';
import { coreDefine } from '../build-common/version.mjs';

const debug = process.argv[2] === 'debug';
const output = resolve(process.argv[3]);
const config = options({ core: 'real', skin: 'linux' });
const versionDefine = coreDefine();
config.outdir = join(output, 'ui');
config.write = false;
Object.assign(config.define, versionDefine);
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
        import { info as uiInfo } from './packages/ui/src/app/context.ts';
        export * from ${JSON.stringify(coreEntry('real'))};
        export function createSuperJLU(host, opts) {
          // A Linux tray consumes the same snapshot as a native widget.
          const info = async () => {
            const value = await host.info();
            // The native queue can be populated even before a notification daemon starts.
            return { ...value, capabilities: [...new Set([...value.capabilities, 'widgets', 'schedule-notifications'])] };
          };
          // Core handles resume independently. The shared UI only reads AppInfo at boot.
          host.on(event => {
            if (event.type === 'resume') void host.info().then(value => {
              uiInfo.value = { ...uiInfo.peek(), capabilities: value.capabilities };
            }).catch(() => {});
          });
          ${debug ? 'const app =' : 'return'} create({ ...host, info }, {
            ...opts, widgetStyle: { theme: widgetTheme, strings: widgetStrings },
            ${debug ? 'simulatorBase: globalThis.__sjSimulatorBase,' : ''}
          });
          ${debug ? `
          if (globalThis.__sjSimulatorBase) {
            const sendReport = text => {
              void window.webkit.messageHandlers.superjlu.postMessage({ id: 0, op: 'test.report', args: [text] });
            };
            const report = (name, started) => {
              sendReport('SuperJLU ' + name + ' ' + (performance.now() - started).toFixed(3) + ' ms');
            };
            const consoleError = console.error.bind(console);
            const reportError = () => sendReport('SuperJLU console-error');
            console.error = (...args) => { reportError(); consoleError(...args); };
            addEventListener('error', reportError, true);
            addEventListener('unhandledrejection', reportError);
            const { start, verify } = app.auth;
            const syncAll = app.sync.all;
            let loginStarted;
            app.auth.start = (...args) => {
              loginStarted = performance.now();
              return start(...args);
            };
            app.auth.verify = async (...args) => {
              const step = await verify(...args);
              if (step.step === 'success' && loginStarted !== undefined)
                report('ui-login', loginStarted);
              return step;
            };
            app.sync.all = async (...args) => {
              const started = performance.now();
              const result = await syncAll(...args);
              if (Object.values(result).every(module => module.status === 'ok'))
                report('ui-sync', started);
              return result;
            };
          }
          return app;` : ''}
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

const root = resolve(UI, '../core');
const { build: buildCore } = createRequire(new URL('../../packages/core/package.json', import.meta.url))('esbuild');
const [ui, html, core] = await Promise.all([
  build(config),
  readFile(join(UI, 'src/index.html'), 'utf8'),
  buildCore({
    absWorkingDir: root,
    stdin: {
      contents: "export * from './src/index.ts'; export { importGrades } from './src/import/index.ts';",
      resolveDir: root, sourcefile: 'headless-entry.js',
    },
    inject: ['./src/net/globals.ts'], bundle: true, format: 'iife', target: 'es2020',
    define: versionDefine,
    globalName: 'SuperJLUCore', platform: 'neutral', minify: true, legalComments: 'inline',
    outfile: join(output, 'core.iife.js'), write: false,
  }),
]);
const files = [
  ...ui.outputFiles,
  { path: join(config.outdir, 'index.html'), contents: Buffer.from(injectPreload(
    html.replace('<!--SPRITE-->', genIcons(join(DESIGN, 'icons')).compact), ui.metafile,
    { outdir: config.outdir, absWorkingDir: config.absWorkingDir })) },
];
for (const file of [...files, ...core.outputFiles]) {
  await mkdir(resolve(file.path, '..'), { recursive: true });
  await writeFile(file.path, file.contents);
}
const sizes = files.map(file => brotliCompressSync(file.contents).length);
console.log(`Linux UI Brotli: ${sizes.reduce((sum, bytes) => sum + bytes, 0)} B`);
