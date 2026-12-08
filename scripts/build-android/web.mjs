import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { options, writeHtml } from '../../packages/ui/scripts/build.mjs';
import { guard } from '../build-common/guard.mjs';

const uiRequire = createRequire(new URL('../../packages/ui/package.json', import.meta.url));
const { build } = uiRequire('esbuild');
const here = fileURLToPath(new URL('.', import.meta.url));
const output = process.argv[2];
const html = writeHtml();

for (const variant of ['debug', 'release']) {
  const config = options({ core: 'real' });
  const dir = join(output, variant);
  const platform = {
    name: 'android-shell',
    setup(bundle) {
      bundle.onResolve({ filter: /^#core$/ }, () => ({ path: join(here, variant === 'debug' ? 'core-debug.ts' : 'core.ts') }));
      bundle.onResolve({ filter: /^\.\/bridge\/index\.ts$/ }, () => ({ path: join(here, 'bridge.ts') }));
      bundle.onResolve({ filter: /^\.\.\/pages\/more\/index\.tsx$/ }, () => ({ path: join(here, 'more.tsx') }));
    },
  };
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const result = await build({ ...config, outdir: dir, plugins: [guard(platform), ...config.plugins] });
  writeFileSync(join(dir, 'index.html'), html);
  if (variant === 'debug') cpSync('apps/android/testpage', join(dir, 'testpage'), { recursive: true });
  const bytes = Object.values(result.metafile.outputs).reduce((sum, output) => sum + output.bytes, Buffer.byteLength(html));
  console.log(`Android ${variant} · UI + 真实核心 ${bytes} B`);
}
