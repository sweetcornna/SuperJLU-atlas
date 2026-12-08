// 桥协议：信封编码、回复匹配、超时、事件、对任意输入的健壮性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRpcHost, decodeInbound, HostCallError, isHostEvent, timeoutFor, type Envelope } from '../../src/bridge/rpc.ts';
import { hasAndroidHost } from '../../src/bridge/android.ts';
import { hasWebkitHost } from '../../src/bridge/webkit.ts';
import { hasWebView2Host } from '../../src/bridge/webview2.ts';
import { rng } from './prng.ts';

test('异步通道：按 id 匹配乱序回复，参数位置正确，末尾 undefined 去掉', async () => {
  const sent: Envelope[] = [];
  const host = createRpcHost({ send: m => { sent.push(m); } });
  const a = host.prefs.get('theme');
  const b = host.store.set('k', { x: 1 });
  assert.deepEqual(sent.map(m => [m.op, m.args]), [['prefs.get', ['theme']], ['store.set', ['k', { x: 1 }]]]);
  host.deliver(JSON.stringify({ id: sent[1]!.id, ok: true }));
  host.deliver({ id: sent[0]!.id, ok: true, result: 'dark' });
  assert.equal(await a, 'dark');
  assert.equal(await b, undefined);
  assert.equal(host.pending(), 0);
});

test('错误回复变成 HostCallError（code 合法化）', async () => {
  const sent: Envelope[] = [];
  const host = createRpcHost({ send: m => { sent.push(m); } });
  const p = host.http.request({ method: 'GET', url: 'https://x', headers: [], timeoutMs: 1000 });
  host.deliver({ id: sent[0]!.id, ok: false, error: { code: 'tls', message: '握手失败' } });
  await assert.rejects(p, (e: unknown) => e instanceof HostCallError && e.code === 'tls' && e.message === '握手失败' && e.op === 'http.request');
  const q = host.ui.ready();
  host.deliver({ id: sent[1]!.id, ok: false, error: { code: 'weird' } });
  await assert.rejects(q, (e: unknown) => e instanceof HostCallError && e.code === 'internal');
});

test('WithReply 通道：send 返回的 Promise 既可是信封也可是裸结果；reject → internal', async () => {
  let mode = 0;
  const host = createRpcHost({ send: m => mode === 0 ? Promise.resolve({ id: m.id, ok: true, result: 42 }) : mode === 1 ? Promise.resolve(['a']) : Promise.reject(new Error('Untrusted bridge frame')) });
  assert.equal(await host.prefs.get('a'), 42);
  mode = 1; assert.deepEqual(await host.store.list(), ['a']);
  mode = 2; await assert.rejects(host.store.list(), /Untrusted/);
});

test('超时：普通调用 30 s，http 用请求超时 + 5 s，需要用户操作的不设', async () => {
  assert.equal(timeoutFor('store.get', []), 30000);
  assert.equal(timeoutFor('http.request', [{ timeoutMs: 8000 }]), 13000);
  assert.equal(timeoutFor('file.save', []), 0);
  const timers: (() => void)[] = [];
  const host = createRpcHost({ send: () => {} }, { setTimeout: ((f: () => void) => { timers.push(f); return 0; }) as unknown as typeof setTimeout, clearTimeout: (() => {}) as typeof clearTimeout });
  const p = host.store.get('x');
  timers[0]!();
  await assert.rejects(p, (e: unknown) => e instanceof HostCallError && e.code === 'timeout');
  host.deliver({ id: 1, ok: true, result: 1 }); // 迟到的回复被丢弃
  assert.equal(host.pending(), 0);
});

test('事件：合法事件分发给所有监听者，取消订阅生效；非法事件丢弃', () => {
  const host = createRpcHost({ send: () => {} });
  const got: string[] = [];
  const off = host.on(e => got.push(e.type));
  host.deliver({ event: { type: 'resume' } });
  host.deliver(JSON.stringify({ event: { type: 'colorScheme', value: 'dark' } }));
  host.deliver({ event: { type: 'colorScheme', value: 'blue' } });
  host.deliver({ event: { type: 'nope' } });
  off();
  host.deliver({ event: { type: 'pause' } });
  assert.deepEqual(got, ['resume', 'colorScheme']);
  assert.ok(isHostEvent({ type: 'deepLink', url: 'superjlu://tab/grades' }));
  assert.ok(!isHostEvent({ type: 'deepLink' }));
});

test('契约 v1.3 事件：storageReset / storeChanged 经真实通道（deliver）送达监听者；字段不对的丢弃', () => {
  const host = createRpcHost({ send: () => {} });
  const got: unknown[] = [];
  host.on(e => got.push(e));
  host.deliver({ event: { type: 'storageReset', reason: 'key-missing' } });
  host.deliver(JSON.stringify({ event: { type: 'storageReset', reason: 'corrupt' } }));
  host.deliver({ event: { type: 'storageReset', reason: 'wiped' } });
  host.deliver({ event: { type: 'storageReset' } });
  host.deliver({ event: { type: 'storeChanged', names: ['profile', 'grades'] } });
  host.deliver({ event: { type: 'storeChanged', names: 'profile' } });
  host.deliver({ event: { type: 'storeChanged', names: [1] } });
  assert.deepEqual(got, [
    { type: 'storageReset', reason: 'key-missing' },
    { type: 'storageReset', reason: 'corrupt' },
    { type: 'storeChanged', names: ['profile', 'grades'] },
  ]);
});

test('decodeInbound 模糊测试：任意输入不抛异常', () => {
  const r = rng(99);
  const atoms = [null, undefined, 0, 1, -1, 'x', '', true, false, [], {}, { id: 1 }, { ok: true }, { event: null }, '{"id":', '{"id":1,"ok":false,"error":"s"}'];
  const pick = () => atoms[Math.floor(r() * atoms.length)];
  for (let i = 0; i < 5000; i++) {
    const o: Record<string, unknown> = {};
    for (const k of ['id', 'ok', 'result', 'error', 'event', 'type']) if (r() < 0.5) o[k] = r() < 0.3 ? { code: pick(), message: pick(), type: pick() } : pick();
    const input = r() < 0.3 ? JSON.stringify(o).slice(0, Math.floor(r() * 40)) : r() < 0.5 ? o : pick();
    const out = decodeInbound(input);
    if (out && 'reply' in out) assert.equal(typeof out.reply.id, 'number');
  }
});

test('宿主识别', () => {
  assert.ok(hasAndroidHost('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36 SuperJLU-Android/1.0'));
  assert.ok(!hasAndroidHost('Mozilla/5.0 (Linux; Android 15) Chrome/131'));
  assert.ok(hasWebkitHost({ webkit: { messageHandlers: { superjlu: { postMessage() {} } } } }));
  assert.ok(!hasWebkitHost({ webkit: { messageHandlers: {} } }));
  assert.ok(hasWebView2Host({ chrome: { webview: { postMessage() {} } } }));
  assert.ok(!hasWebView2Host({}));
});
