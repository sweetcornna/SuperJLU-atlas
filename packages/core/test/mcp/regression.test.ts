import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpHandler } from '../../src/mcp/index.ts';
import { fakeSuperJLU } from './fake.ts';

import { meta } from './protocol-fixture.ts';

test('core-B47、core-B48 自定义方案由 App 计算，保留统一的选课和加权口径', async () => {
  const { app, calls } = fakeSuperJLU();
  const handle = createMcpHandler(app);
  const response = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { _meta: meta, name: 'compute_gpa_with_scheme', arguments: { scheme: '我的方案', term: '2026-1', rule: 'reported' } } });
  assert.deepEqual(calls, [{ method: 'grades.compute', args: [{ scheme: 'saved-1', rule: 'reported', terms: ['2026-1'] }] }]);
  assert.equal(response?.result?.structuredContent?.gpa, 3.9);
  assert.equal(response?.result?.structuredContent?.weightedScore, 90);
  assert.equal(response?.result?.structuredContent?.courses, 1);
});

test('core-B56 没有缓存时，MCP 读 OA 仍不刷新', async () => {
  const { app, calls, state } = fakeSuperJLU();
  state.notices = [];
  const handle = createMcpHandler(app);
  const response = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { _meta: meta, name: 'oa_notices', arguments: { refresh: false } } });
  assert.deepEqual(response?.result?.structuredContent?.items, []);
  assert.deepEqual(calls, [{ method: 'notices.search', args: [''] }]);
});
