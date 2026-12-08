import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import * as fc from 'fast-check';
import { PortableSearchParams } from '../../src/net/globals.ts';
import { makeHost } from './fake.ts';
import { request as mcpRequest } from '../mcp/protocol-fixture.ts';

const workspace = new URL('../../', import.meta.url);
const file = (path: string) => readFileSync(new URL(path, workspace), 'utf8');
before(() => execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: workspace }));

test('R5L-10：发布构建在空 VM 中向 CLI 和 MCP 注入同一个版本', async () => {
  const release = '2.17.3';
  const build = (version: string) => execFileSync(process.execPath, ['scripts/build.mjs'], {
    cwd: workspace, env: { ...process.env, RELEASE_VERSION: version },
  });
  const defaultVersion = JSON.parse(file('package.json')).version;
  const configuredVersion = process.env.RELEASE_VERSION ?? '';
  if (configuredVersion) build('');
  const defaultBundle = file('dist/core.iife.js');
  build(release);
  const versionedBundle = file('dist/core.iife.js');
  build(configuredVersion);
  for (const [bundle, version] of [[defaultBundle, defaultVersion], [versionedBundle, release]]) {
    const context = createContext({ host: makeHost().host });
    runInContext(bundle, context);
    const result = await runInContext(`(async () => {
      const app = SuperJLUCore.createSuperJLU(host);
      let output;
      const code = await app.cli.run(['--version', '--json'], { out: text => { output = text; }, err() {} });
      const reply = await app.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'vm', version: '1' } } });
      return JSON.stringify([code, JSON.parse(output).version, reply.result.serverInfo.version]);
    })()`, context);
    assert.deepEqual(JSON.parse(result), [0, version, version]);
  }
});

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
  const values = new Map<unknown, unknown>();
  const dispatch = ({ op, args }: { op: string; args: unknown[] }) => {
    if (op === 'store.set') values.set(args[0], args[1]);
    if (op === 'store.get') return values.get(args[0]) ?? null;
    return op === 'info' ? info : op === 'legacy.list' || op === 'store.list' ? [] : null;
  };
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
  let initialized = false, writes = 0;
  const requests = [JSON.stringify(mcpRequest('tools/call', { name: 'compute_gpa', arguments: {} }))];
  const responses: string[] = [];
  const windows = createContext({ chrome: { webview: {
    addEventListener(_event: string, handler: typeof receive) { receive = handler; },
    postMessage(message: { id: number; op: string; args: unknown[] }) {
      if (message.op === 'store.get') initialized = true;
      if (message.op === 'store.set') writes++;
      if (message.op === 'stdio.out') responses.push(String(message.args[0]));
      if (message.op === 'stdio.err') windowsReady.reject(new Error(String(message.args[0])));
      if (message.op === 'stdio.exit') windowsReady.resolve(Number(message.args[0]));
      const result = message.op === 'stdio.args' ? { argv: ['mcp'], csvEnv: {} } :
        message.op === 'stdio.read' ? requests.shift() ?? null : dispatch(message);
      queueMicrotask(() => receive({ data: { id: message.id, ok: true, result } }));
    },
  } } });
  runInContext(bundle, windows);
  runInContext(file('../../apps/windows/headless/stdio.js'), windows);
  assert.equal(await windowsReady.promise, 0);
  assert.ok(JSON.parse(responses[0]!).result?.content, responses[0]);
  assert.equal(initialized, true);
  assert.equal(writes, 0);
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

test('R2-5：三种正式包在空 VM 中初始化、演示课表、绩点、ICS 和 MCP', () => {
  const testCode = `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { SourceTextModule, createContext, runInContext } from 'node:vm';
    import { makeCasHost } from './test/app/fake.ts';
    import { blankSaved } from './src/state.ts';
    for (const format of ['esm', 'cjs', 'iife']) {
      const { host, record, attempts } = makeCasHost();
      const compare = host.store.compareAndSet;
      host.store.compareAndSet = async (...args) => {
        host.store.compareAndSet = compare;
        await host.store.set(args[0], { version: 2, active: blankSaved(), inactive: [] });
        return compare(...args);
      };
      const context = createContext({ host });
      const path = new URL('dist/core.' + format + '.js', import.meta.url);
      if (format === 'esm') {
        const modules = new Map();
        function load(url) {
          if (modules.has(url.href)) return modules.get(url.href);
          const compiled = new SourceTextModule(readFileSync(url, 'utf8'), {
            identifier: url.href, context,
            async importModuleDynamically(specifier, owner) {
              const imported = link(specifier, owner);
              if (imported.status === 'unlinked') await imported.link(link);
              if (imported.status === 'linked') await imported.evaluate();
              return imported;
            },
          });
          modules.set(url.href, compiled);
          return compiled;
        }
        function link(specifier, owner) { return load(new URL(specifier, owner.identifier)); }
        const esm = load(path);
        await esm.link(link);
        await esm.evaluate();
        context.bundle = esm.namespace;
      } else {
        if (format === 'cjs') context.module = { exports: {} };
        runInContext(readFileSync(path, 'utf8'), context);
        context.bundle = format === 'iife' ? context.SuperJLUCore : context.module.exports;
      }
      const result = await runInContext(\`(async () => {
        const app = bundle.createSuperJLU(host, { now: () => new Date('2026-09-07T00:00:00Z') });
        await app.init();
        await app.settings.set('theme', 'dark');
        await app.demo.enter();
        const week = app.schedule.week(app.schedule.currentWeek()).length;
        const gpa = app.grades.compute({ scheme: 'comprehensive' }).gpa;
        const ics = app.schedule.exportIcs();
        await app.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize',
          params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'vm', version: '1' } } });
        await app.mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
        const response = await app.mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call',
          params: { name: 'compute_gpa', arguments: {} } });
        const count = (await app.grades.importFile('成绩.csv', 'v86zzCyzybyoLNGnt9YKsuLK1Cw5MCwy')).count;
        return JSON.stringify([typeof TextDecoder, typeof URL, typeof document,
          app.state.get().ready, week, gpa, ics.startsWith('BEGIN:VCALENDAR'), response.result.structuredContent.gpa, count]);
      })()\`, context);
      assert.deepEqual(JSON.parse(result), ['undefined', 'undefined', 'undefined', true, 13, 3.662, true, 3.662, 1], format);
      assert.equal(record.network, 0, format);
      assert.deepEqual(attempts.map(write => write.written), [null, 2], format);
    }
  `;
  execFileSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '--disable-warning=ExperimentalWarning', '--eval', testCode], { cwd: workspace });
});

test('R2-7 / R2-16：无 URL 的压缩包拒绝 OA 分页参数变化并保留 CLI 过期退出码', async () => {
  const { host } = makeHost();
  const calls: string[] = [];
  let unauthorized = false;
  host.http.request = async req => {
    calls.push(req.url);
    const target = new URL(req.url);
    target.searchParams.set('startPage', '2');
    return { url: req.url, status: unauthorized ? 401 : 302, headers: unauthorized ? [] : [['location', target.href]], body: '' };
  };
  const context = createContext({ host, setTimeout, clearTimeout });
  runInContext(file('dist/core.iife.js'), context);
  const result = await runInContext(`(async () => {
    const app = SuperJLUCore.createSuperJLU(host);
    try { await app.notices.refresh(); } catch (error) { return error.message; }
  })()`, context);
  assert.match(result, /OA.*地址/);
  assert.equal(calls.length, 1);
  unauthorized = true;
  const expired = await runInContext(`(async () => {
    const app = SuperJLUCore.createSuperJLU(host);
    const lines = [];
    const code = await app.cli.run(['oa', 'notices', '--refresh', '--json'], { out: line => lines.push(line), err: line => lines.push(line) });
    return JSON.stringify({ code, lines });
  })()`, context);
  const output = JSON.parse(expired);
  assert.equal(output.code, 3);
  assert.match(output.lines.join(''), /登录已过期/);
  assert.equal(calls.length, 2);
});

test('R2-7：兼容 URLSearchParams 的有序条目和重复键与原生一致', () => {
  const key = fc.constantFrom('startPage', 'channelId', '重复', 'a+b');
  fc.assert(fc.property(fc.array(fc.tuple(key, fc.string()), { maxLength: 12 }), entries => {
    const encoded = new URLSearchParams(entries).toString();
    const params = new PortableSearchParams(encoded);
    assert.deepEqual([...params], entries);
    assert.equal(params.toString(), encoded);
  }), { seed: 20261208, numRuns: 300 });
});

test('微信 CJS：关闭较新的 JavaScript API 后仍能初始化和计算绩点', async () => {
  const { host } = makeHost();
  const context = createContext({ module: { exports: {} }, host });
  runInContext(`
    globalThis.globalThis = undefined;
    Array.prototype.flat = Array.prototype.flatMap = undefined;
    String.prototype.matchAll = String.prototype.replaceAll = undefined;
    Object.fromEntries = Promise.allSettled = undefined;
  `, context);
  runInContext(file('dist/core.cjs.js'), context);
  const [ready, score, grade] = await runInContext(`(async () => {
    const core = module.exports.createSuperJLU(host);
    await core.init();
    await core.demo.enter();
    const [grade] = module.exports.makeGrades([{ name: '数学', scoreText: '９０分', credit: 2, term: 'T' }]);
    return [core.state.get().ready, grade.score, module.exports.createGradeRules().pointOf(grade, 'jlu-2016')];
  })()`, context);
  assert.deepEqual([ready, score, grade], [true, 90, 4]);
});

test('R4-16：ESM 首屏静态图最多四份且合计不超过 40 KB Brotli', async t => {
  const { brotliCompressSync } = await import('node:zlib');
  const entry = new URL('dist/core.esm.js', workspace);
  const visited = new Set<string>([entry.href]);
  let bytes = 0;
  for (const path of visited) {
    const source = readFileSync(new URL(path), 'utf8');
    assert.equal(/PortalInformation!getInformation|CounterClockwiseContourIntegral/.test(source), false, path);
    bytes += brotliCompressSync(source).length;
    for (const match of source.matchAll(/\b(?:from|import)\s*["'](\.[^"']+\.js)["']/g)) {
      visited.add(new URL(match[1]!, path).href);
    }
  }
  assert.ok(visited.size <= 4, `${visited.size} 份静态文件`);
  assert.ok(bytes <= 40 * 1024, `${bytes} B Brotli`);
  t.diagnostic(`${visited.size} 份静态文件，${bytes} B Brotli`);
});
