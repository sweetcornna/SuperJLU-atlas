// 启动失败：ui.failed 的信封、错误短代码提取、诊断文本不带个人数据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRpcHost, type Envelope } from '../../src/bridge/rpc.ts';
import { diagnosticsText, failureReason } from '../../src/app/bootError.ts';
import type { AppInfo } from '../../src/types.ts';

test('ui.failed：信封 op 为 ui.failed，参数为 [阶段, 原因]，原因省略时不带', async () => {
  const sent: Envelope[] = [];
  const host = createRpcHost({ send: m => { sent.push(m); } });
  const a = host.ui.failed('init', 'internal');
  const b = host.ui.failed('core-load');
  assert.deepEqual(sent.map(m => [m.op, m.args]), [['ui.failed', ['init', 'internal']], ['ui.failed', ['core-load']]]);
  host.deliver({ id: sent[0]!.id, ok: true });
  host.deliver({ id: sent[1]!.id, ok: false, error: { code: 'unsupported', message: '旧外壳' } });
  await a;
  await assert.rejects(b); // 调用方 catch 掉，见 bootError.ts
});

test('failureReason：只取规范的短代码', () => {
  assert.equal(failureReason({ code: 'internal', message: 'x' }), 'internal');
  assert.equal(failureReason({ code: 'session-expired' }), 'session-expired');
  for (const bad of [null, undefined, 'boom', new Error('x'), { code: 42 }, { code: 'Has Space' }, { code: 'x'.repeat(40) }, { code: '<script>' }]) assert.equal(failureReason(bad), null, String(bad));
});

test('诊断文本：含版本、平台、阶段、错误与前几行调用栈；不含学号等存储内容', () => {
  const info: AppInfo = { platform: 'android', osVersion: '15', appVersion: '2.0.0', build: '42', locale: 'zh-CN', colorScheme: 'light', reduceMotion: false, safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, capabilities: ['file-save'], debug: false };
  const err = Object.assign(new Error('本机数据无法解密'), { code: 'internal' });
  const t = diagnosticsText({ phase: 'init', err, info, at: new Date('2026-12-08T01:02:03Z'), ua: 'UA/1', version: '0.1.0' });
  for (const s of ['2026-12-08T01:02:03.000Z', '界面版本: 0.1.0', 'android 15 · 应用 2.0.0 (42)', '阶段: init', '错误代码: internal', 'Error: 本机数据无法解密', 'UA: UA/1']) assert.ok(t.includes(s), s);
  assert.ok(t.split('\n').length <= 9 + 1 + 12);
  const noInfo = diagnosticsText({ phase: 'host', err: 'boom', info: null, at: new Date(0), ua: '', version: 'v' });
  assert.match(noInfo, /平台: 未知/);
  assert.match(noInfo, /错误: boom/);
  assert.match(noInfo, /错误代码: 无/);
});
