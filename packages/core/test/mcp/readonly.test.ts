import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import { createSuperJLU } from '../../src/app.ts';
import { requireRoomPath } from '../../src/net/emap-policy.ts';
import { makeHost } from '../app/fake.ts';

test('R2-4：MCP 校区工具只访问已知的只读教室入口与字典', async () => {
  const { host } = makeHost();
  const paths: string[] = [];
  const metadata = '/jwapp/sys/kxjas/modules/kxjscx.do';
  const dictionary = '/jwapp/code/83a986fc-e677-400e-99a4-c7bb39c2ca35.do';
  host.http.request = async req => {
    const path = new URL(req.url).pathname;
    paths.push(req.method + ' ' + path);
    const data = path === metadata ? { dicts: { XXXQDM: dictionary } } :
      path === dictionary ? { rows: [{ id: '01', name: '前卫' }] } : {};
    return { url: req.url, status: 200, headers: [['content-type', 'application/json'], ['set-cookie', '_WEU=fixture; Path=/']],
      body: Buffer.from(JSON.stringify(data)).toString('base64') };
  };
  const app = createSuperJLU(host);
  const rpc = (id: number, method: string, params: object) => app.mcp.handle({ jsonrpc: '2.0', id, method, params });
  await rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
  await app.mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const call = await rpc(2, 'tools/call', { name: 'list_campuses', arguments: {} }) as { result: { structuredContent: { items: unknown[] } } };
  assert.deepEqual(call.result.structuredContent.items, [{ id: '01', name: '前卫' }]);
  assert.deepEqual(paths, ['GET /jwapp/sys/kxjas/*default/index.do', 'POST ' + metadata, 'POST ' + dictionary]);
});

test('R2-4：读取路径匹配完整端点，拒绝未知命名空间和额外参数', () => {
  const origin = 'https://iedu.jlu.edu.cn';
  const read = '/jwapp/sys/kxjas/modules/kxjscx/cxkxjs.do';
  assert.doesNotThrow(() => requireRoomPath(new URL(read, origin)));
  fc.assert(fc.property(fc.string(), value => {
    assert.throws(() => requireRoomPath(new URL('/fixtures/' + encodeURIComponent('test-' + value), origin)));
    assert.throws(() => requireRoomPath(new URL(read + '?value=' + encodeURIComponent(value), origin)));
  }), { seed: 20261208, numRuns: 200 });
});
