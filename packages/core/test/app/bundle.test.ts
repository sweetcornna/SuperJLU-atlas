import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { makeHost } from './fake.ts';

const workspace = new URL('../../', import.meta.url);
const file = (path: string) => readFileSync(new URL(path, workspace), 'utf8');
before(() => execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: workspace }));

test('REV3-6：正式 IIFE 在只提供 HostBridge 的 VM 初始化、迁移并导入', async () => {
  const { host, record } = makeHost();
  host.legacy = {
    async list() { return ['data/calendar.json']; },
    async read() { return Buffer.from('{"term":"T","first_monday":"2026-09-07"}').toString('base64'); },
  };
  const context = createContext({ host });
  runInContext(file('dist/core.iife.js'), context, { filename: 'core.iife.js' });
  const state = await runInContext(`(async () => {
    const core = SuperJLUCore.createSuperJLU(host);
    await core.init();
    await core.grades.importFile('成绩.csv', 'v86zzCyzybyoLNGnt9YKsuLK1Cw5MCwy');
    return core.state.get();
  })()`, context);
  assert.deepEqual([state.ready, state.calendar.termStart, state.grades[0].name, record.network],
    [true, '2026-09-07', '测试', 0]);
});

test('REV3-6：Linux 与 Windows 启动脚本读取正式 IIFE 工厂', async () => {
  const bundle = file('dist/core.iife.js');
  const linuxReady = Promise.withResolvers<void>();
  const info = await makeHost().host.info();
  const dispatch = ({ op }: { op: string }) => op === 'info' ? info : op === 'legacy.list' ? [] : null;
  const linux = createContext({
    __nativeRequest(request: string, reply: (response: string) => void) {
      const message = JSON.parse(request);
      reply(JSON.stringify({ id: message.id, ok: true, result: dispatch(message) }));
    },
    __readyForInput: linuxReady.resolve,
    __write: (message: string) => linuxReady.reject(new Error(message)),
    __finish: (code: number) => linuxReady.reject(new Error(String(code))),
  });
  runInContext(file('../../apps/linux/src/transport.js'), linux);
  runInContext(file('../../apps/linux/src/headless.js'), linux);
  runInContext(bundle, linux);
  await runInContext('__start(true)', linux);
  await linuxReady.promise;

  const windowsReady = Promise.withResolvers<number>();
  let receive: (message: unknown) => void;
  let initialized = false;
  const windows = createContext({ chrome: { webview: {
    addEventListener(_event: string, handler: typeof receive) { receive = handler; },
    postMessage(message: { id: number; op: string; args: unknown[] }) {
      if (message.op === 'store.get') initialized = true;
      if (message.op === 'stdio.err') windowsReady.reject(new Error(String(message.args[0])));
      if (message.op === 'stdio.exit') windowsReady.resolve(Number(message.args[0]));
      const result = message.op === 'stdio.args' ? { argv: ['mcp'] } : dispatch(message);
      queueMicrotask(() => receive({ data: { id: message.id, ok: true, result } }));
    },
  } } });
  runInContext(bundle, windows);
  runInContext(file('../../apps/windows/headless/stdio.js'), windows);
  assert.equal(await windowsReady.promise, 0);
  assert.equal(initialized, true);
});

test('REV3-20：ESM 主包不含 Excel 解析器或 GB18030 映射，首次导入走拆分产物', async () => {
  const main = file('dist/core.esm.js');
  assert.equal(/XLSX|BIFF8/.test(main), false);
  const { createSuperJLU } = await import(new URL('dist/core.esm.js', workspace).href);
  const app = createSuperJLU(makeHost().host);
  await app.init();
  for (const name of ['sample.xlsx', 'sample.xls']) {
    const bytes = readFileSync(new URL('../import/' + name, import.meta.url));
    assert.equal((await app.grades.importFile(name, bytes.toString('base64'))).count, 3);
  }
});
