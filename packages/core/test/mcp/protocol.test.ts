import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import fc from 'fast-check';
import { createMcpHandler, handleMcpLine } from '../../src/mcp/index.ts';
import { fakeSuperJLU } from './fake.ts';
import { meta, request } from './protocol-fixture.ts';

const init = (protocolVersion: string) => ({ jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion, capabilities: {}, clientInfo: { name: 'fake-client', version: '1' } } });
const ready = { jsonrpc: '2.0', method: 'notifications/initialized' };

test('现代发现、请求版本、完成响应和旧协议握手各自遵循对应版本', async () => {
  const { app } = fakeSuperJLU();
  const handle = createMcpHandler(app);
  const { result } = await handle(request('server/discover'));
  assert.deepEqual(result.supportedVersions, ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
  assert.deepEqual(result.capabilities, { tools: {}, resources: {} });
  assert.equal(result._meta['io.modelcontextprotocol/serverInfo'].name, 'SuperJLU Atlas');
  assert.equal((await handle(request('ping'))).result.resultType, 'complete');
  assert.equal((await handle(request('initialize'))).error.code, -32601);
  const invalidVersion = request('server/discover');
  invalidVersion.params._meta = { ...meta, 'io.modelcontextprotocol/protocolVersion': 'future' };
  const versionError = (await handle(invalidVersion)).error;
  assert.equal(versionError.code, -32022);
  assert.equal(versionError.data.requested, 'future');
  assert.deepEqual(versionError.data.supported, result.supportedVersions);
  for (const badMeta of [{}, { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }, null]) {
    assert.equal((await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: badMeta } })).error.code, -32602);
  }

  for (const version of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25', '2090-01-01']) {
    const legacy = createMcpHandler(app);
    const negotiated = await legacy(init(version));
    assert.equal(negotiated.result.protocolVersion, version === '2090-01-01' ? '2025-11-25' : version);
    const list = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
    assert.equal((await legacy(list)).error.code, -32602);
    assert.equal(await legacy(ready), undefined);
    assert.equal((await legacy(list)).result.resultType, undefined);
    const call = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'session_status' } };
    const answer = (await legacy(call)).result;
    assert.equal(JSON.parse(answer.content[0].text).jwxt, 'ok');
    assert.equal(Boolean(answer.structuredContent), version >= '2025-06-18');
    const batch = await legacy([{ jsonrpc: '2.0', id: 4, method: 'ping' }, { jsonrpc: '2.0', method: 'ignored' }]);
    if (version === '2025-03-26') assert.deepEqual(batch, [{ jsonrpc: '2.0', id: 4, result: {} }]);
    else assert.equal(batch.error.code, -32600);
  }
});

test('协议错误、参数错误、工具错误、通知及资源', async () => {
  const { app, calls, state } = fakeSuperJLU();
  state.ready = false;
  const handle = createMcpHandler(app);
  assert.equal((await handle(request('unknown'))).error.code, -32601);
  assert.equal((await handle(request('tools/call', { name: 'academic.recalculate' }))).error.code, -32602);
  assert.equal((await handle(request('tools/call', { name: 'exams', arguments: [] }))).error.code, -32602);
  assert.equal((await handle(request('tools/list', { cursor: '12.2' }))).error.code, -32602);
  assert.equal((await handle(request('resources/read', { uri: 'superjlu://unknown' }))).error.code, -32602);
  for (const args of [{ date: '2026-02-31' }, { week: 2 }, { limit: 100, date: '2026-09-09' }, { extra: 'x' }]) {
    const response = await handle(request('tools/call', { name: 'courses_on_day', arguments: args }));
    assert.equal(response.result.isError, true);
    assert.equal(response.result.structuredContent, undefined);
  }
  assert.equal(await handle({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'free_rooms' } }), undefined);
  assert.ok(calls.every(call => call.method === 'init'));
  assert.equal((await handle(request('resources/templates/list'))).result.resourceTemplates.length, 0);

  const resources = (await handle(request('resources/list'))).result.resources;
  assert.equal(resources.length, 4);
  assert.equal(calls.filter(call => call.method === 'init').length, 1);
  for (const { uri } of resources) {
    const { result } = await handle(request('resources/read', { uri }));
    assert.equal(result.contents[0].uri, uri);
    assert.equal(result.contents[0].mimeType, 'application/json');
    assert.equal(typeof JSON.parse(result.contents[0].text), 'object');
  }
});

test('并发请求和取消不会阻塞 ping，也不返回已经取消的结果', async () => {
  const { app } = fakeSuperJLU();
  let resolveRooms: (rows: Room[]) => void;
  type Room = Awaited<ReturnType<typeof app.rooms.query>>[number];
  app.rooms.query = () => new Promise(resolve => { resolveRooms = resolve; });
  const handle = createMcpHandler(app);

  const waiting = handle(request('tools/call', { name: 'free_rooms', arguments: { campus: '01' } }, 'rooms'));
  const other = await handle(request('tools/call', { name: 'list_grades' }, 1));
  assert.equal(other.result.structuredContent.total, 2);
  assert.equal((await handle(request('ping', {}, 'rooms'))).error.code, -32600);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'rooms' } }), undefined);
  assert.equal(await waiting, undefined);
  assert.equal((await handle(request('ping', {}, 'rooms'))).id, 'rooms');
  resolveRooms!([]);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'absent' } }), undefined);
});

test('任意 JSON 与截断的 stdio 行都能安全处理', async () => {
  const { app } = fakeSuperJLU();
  const handle = createMcpHandler(app);
  const envelopes = fc.record({ jsonrpc: fc.constant('2.0'), id: fc.oneof(fc.integer(), fc.string(), fc.constant(null)),
    method: fc.oneof(fc.string(), fc.constantFrom('initialize', 'tools/list', 'tools/call', 'resources/read', 'ping')),
    params: fc.jsonValue() });
  await fc.assert(fc.asyncProperty(fc.oneof(fc.jsonValue(), envelopes), async input => {
    const response = await handle(input);
    if (response === undefined) return;
    assert.equal(response.jsonrpc, '2.0');
    assert.equal((response.result !== undefined) !== (response.error !== undefined), true);
    if (response.error) {
      assert.equal(Number.isInteger(response.error.code), true);
      assert.equal(typeof response.error.message, 'string');
      if (response.id !== null) assert.deepEqual(response.id, input?.id);
    }
    assert.doesNotThrow(() => JSON.stringify(response));
  }), { numRuns: 1000 });
  await fc.assert(fc.asyncProperty(fc.json(), async json => {
    const reply = await handleMcpLine(handle, json.substring(0, json.length - 1));
    if (reply) assert.equal(JSON.parse(reply).jsonrpc, '2.0');
  }), { numRuns: 300 });
  assert.deepEqual(JSON.parse((await handleMcpLine(handle, '{"jsonrpc":'))!).error, { code: -32700, message: 'Parse error' });
});

test('子进程用标准输入输出逐行服务，不为通知打印任何内容', async () => {
  const handler = new URL('../../src/mcp/index.ts', import.meta.url).href;
  const fake = new URL('./fake.ts', import.meta.url).href;
  const script = `
    import { createInterface } from 'node:readline';
    import { createMcpHandler, handleMcpLine } from ${JSON.stringify(handler)};
    import { fakeSuperJLU } from ${JSON.stringify(fake)};
    const handle = createMcpHandler(fakeSuperJLU().app);
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    const inflight = new Set();
    lines.on('line', line => {
      const operation = handleMcpLine(handle, line).then(reply => reply && process.stdout.write(reply))
        .finally(() => inflight.delete(operation));
      inflight.add(operation);
    });
    await onceClosed();
    function onceClosed() { return new Promise(resolve => lines.on('close', async () => { await Promise.all(inflight); resolve(); })); }
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
  const done = once(child, 'exit');
  const lines: string[] = [];
  const errors: Buffer[] = [];
  child.stderr.on('data', chunk => errors.push(chunk));
  createInterface({ input: child.stdout }).on('line', line => lines.push(line));
  child.stdin.end([JSON.stringify(request('server/discover', {}, 8)), '{', JSON.stringify(ready), JSON.stringify(request('ping', {}, 9)), ''].join('\n'));
  const [code] = await done;
  assert.equal(code, 0, Buffer.concat(errors).toString());
  assert.equal(lines.length, 3);
  const responses = lines.map(line => JSON.parse(line));
  assert.equal(responses.find(r => r.id === 8).result.resultType, 'complete');
  assert.equal(responses.find(r => r.id === 9).result.resultType, 'complete');
  assert.equal(responses.find(r => r.id === null).error.code, -32700);
});
