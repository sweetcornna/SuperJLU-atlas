const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

test('R6W-3/4: WebView2 dispatches the reset before resolving the read and can clear the archive', async () => {
  const { createWebView2Host } = await import('../../../scripts/build-windows/webview2.ts');
  const window = new EventTarget();
  const calls = [];
  const webview = new EventTarget();
  webview.postMessage = request => {
    calls.push(request.op);
    const data = request.op === 'store.getVersioned'
      ? { before: { type: 'storageReset', reason: 'corrupt' }, result: { rev: 2 ** 32, value: null } }
      : { result: null };
    queueMicrotask(() => webview.dispatchEvent(new MessageEvent('message', {
      data: { id: request.id, ok: true, ...data }
    })));
  };
  window.chrome = { webview };
  const host = createWebView2Host(window);
  const events = [];
  host.on(event => events.push(event));
  assert.deepEqual(await host.store.getVersioned('core_state'), { rev: 2 ** 32, value: null });
  assert.deepEqual(events, [{ type: 'storageReset', reason: 'corrupt' }]);
  await host.store.clearAll();
  assert.deepEqual(calls, ['store.getVersioned', 'store.clearAll']);
});

test('R4-4: MCP forwards requests to the core without starting the writable CLI', async () => {
  const requests = ['initialize', 'tools/list', 'tools/call'].map((method, index) => ({
    jsonrpc: '2.0', id: index + 1, method
  }));
  const input = requests.map(request => JSON.stringify(request));
  const calls = [];
  const replies = [];
  const { promise, resolve } = Promise.withResolvers();
  let receive;
  const webview = {
    addEventListener(_event, callback) { receive = callback; },
    postMessage({ id, op, args }) {
      calls.push(op);
      let result = null;
      if (op === 'stdio.args') result = { argv: ['mcp'], csvEnv: {} };
      if (op === 'stdio.read') result = input.shift() ?? null;
      if (op === 'stdio.out') replies.push(JSON.parse(args[0]));
      if (op === 'stdio.exit') resolve(args[0]);
      queueMicrotask(() => receive({ data: { id, ok: true, result } }));
    }
  };
  const core = { createSuperJLU: host => ({
    init: () => host.store.set('core_state', {}),
    mcp: { async handle({ jsonrpc, id, method }) {
      if (method === 'tools/call') await host.store.get('core_state');
      return { jsonrpc, id, result: method };
    } }
  }) };
  runInNewContext(readFileSync(path.join(__dirname, '../headless/stdio.js'), 'utf8'), {
    chrome: { webview }, SuperJLUCore: core
  });
  assert.equal(await promise, 0);
  assert.deepEqual(replies.sort((a, b) => a.id - b.id), requests.map(({ jsonrpc, id, method }) => ({
    jsonrpc, id, result: method
  })));
  assert.deepEqual(calls.filter(op => !op.startsWith('stdio.')), ['store.get']);
});
