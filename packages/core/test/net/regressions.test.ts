import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeResponse } from '../../src/net/response.ts';

test('core-B7 decodes a GBK error page using the response charset', () => {
  const response = decodeResponse({
    status: 500, url: 'https://cas.jlu.edu.cn/tpass/login',
    headers: [['content-type', 'text/html; charset="gbk"']],
    body: Buffer.from('c3dcc2ebb4edcef3', 'hex').toString('base64'),
  }, 'https://cas.jlu.edu.cn/tpass/login');
  assert.equal(response.text(), '密码错误');
});
