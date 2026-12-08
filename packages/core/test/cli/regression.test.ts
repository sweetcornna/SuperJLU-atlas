import { createSuperJLU } from '../../src/index.ts';
import { makeHost } from '../app/fake.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from '../../src/cli/index.ts';
import { fakeSuperJLU } from '../mcp/fake.ts';

test('core-B51 CLI 可按学院名称订阅，使用实际栏目 ID', async () => {
  const { app, calls } = fakeSuperJLU();
  const stdout: string[] = [];
  const code = await runCli(app, ['oa', 'subscribe', 'add', '-k', '讲座', '--category', '计算机学院', '--json'],
    { out: text => stdout.push(text), err: text => assert.fail(text) });
  assert.equal(code, 0);
  assert.deepEqual(calls.find(call => call.method === 'notices.subscribe')?.args, ['讲座', ['college:cs'], { channel: 'college:cs', keywords: ['讲座'], depts: [] }]);
  assert.deepEqual(JSON.parse(stdout.join('')).sources, ['college:cs']);
});

test('core-B19：campus --probe 只报告名称、结果、耗时和诊断', async () => {
  const { host } = makeHost();
  host.http.request = async req => ({ status: 204, headers: [], body: '', url: req.url });
  const out: string[] = [];
  const code = await createSuperJLU(host).cli.run(['campus', '--probe', '--json'], {
    out: text => out.push(text), err: text => assert.fail(text),
  });
  assert.equal(code, 0);
  const { items } = JSON.parse(out.join(''));
  assert.equal(items.length, 4);
  for (const item of items) {
    assert.deepEqual(Object.keys(item).sort(), ['detail', 'ms', 'name', 'ok']);
    assert.equal(item.detail, 'HTTP 204');
  }
  assert.doesNotMatch(out.join(''), /vpn_key|vpn_iv|[0-9a-f]{32}/i);
});
