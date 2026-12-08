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
