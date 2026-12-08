import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVersions, createUpdateModule } from '../../src/update/index.ts';
import { ParseError } from '../../src/internal.ts';
import { fakeHost } from '../network/fake.ts';

test('F-7：发布接口 200 HTML 映射为中文解析错误', async () => {
  const host = fakeHost(async req => ({ status: 200, url: req.url, headers: [], body: btoa('<html>maintenance</html>') }));
  host.info = async () => ({ appVersion: '2.0.0', platform: 'linux' }) as Awaited<ReturnType<typeof host.info>>;
  await assert.rejects(createUpdateModule({ host }).check(), error =>
    error instanceof ParseError && error.where === 'update' && /更新.*不是 JSON/.test(error.message));
});

test('R1：安卓版只请求 Atlas 的公开正式发布', async () => {
  const repo = 'sweetcornna/SuperJLU-atlas';
  const url = 'https://github.com/' + repo + '/releases/tag/v2.0.0';
  const host = fakeHost(async req => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, `https://api.github.com/repos/${repo}/releases/latest`);
    assert.ok(req.headers.every(([name]) => !/cookie|authorization/i.test(name)));
    return { status: 200, url: req.url, headers: [],
      body: Buffer.from(JSON.stringify({ tag_name: 'v2.0.0', html_url: url, body: '发行说明' })).toString('base64') };
  });
  host.info = async () => ({ platform: 'android', appVersion: '1.3.4' }) as Awaited<ReturnType<typeof host.info>>;
  assert.deepEqual(await createUpdateModule({ host }).check(), { latest: '2.0.0', url, notes: '发行说明' });
});

test('core-B53：SemVer 预发布、构建元数据和任意长度数字', () => {
  assert.equal(compareVersions('v1.3.5-beta', '1.3.5'), -1);
  assert.equal(compareVersions('1.0.0-beta.11', '1.0.0-beta.2'), 1);
  assert.equal(compareVersions('1.0.0+some', '1.0.0+other'), 0);
  assert.equal(compareVersions('1.2.3-gamma', '1.2.3-1'), 1);
  assert.equal(compareVersions('999999999999999999.1.0', '999999999999999998.1.0'), 1);
  assert.equal(compareVersions('1.2.3garbage', '1.2.3'), null);
});

test('REV2-2 Linux update checks send the Atlas User-Agent with the running version', async () => {
  const host = fakeHost(async req => {
    assert.equal(req.headers.find(([name]) => name.toLowerCase() === 'user-agent')?.[1], 'SuperJLU-Atlas/2.0');
    return { status: 404, url: req.url, headers: [], body: '' };
  });
  host.info = async () => ({ platform: 'linux', appVersion: '2.0' }) as Awaited<ReturnType<typeof host.info>>;
  assert.equal(await createUpdateModule({ host }).check(), null);
});

test('REV2-15 shorter versions keep precedence and malformed release versions report a check error', async () => {
  assert.equal(compareVersions('v2.1.0', '2.0'), 1);
  assert.equal(compareVersions('v2.1', '2'), 1);
  assert.equal(compareVersions('v2.1-rc.1', '2.1.0'), -1);
  assert.equal(compareVersions('v2', '2.0.0'), 0);
  assert.equal(compareVersions('2.0.0.4', '2'), null);
  const host = fakeHost(async req => ({ status: 200, url: req.url, headers: [],
    body: Buffer.from('{"tag_name":"latest"}').toString('base64') }));
  host.info = async () => ({ platform: 'linux', appVersion: '2.0' }) as Awaited<ReturnType<typeof host.info>>;
  await assert.rejects(createUpdateModule({ host }).check(), /无法识别发布版本/);
});

test('R3-27：API 限流后用官方 Releases 页面重定向读取版本', async () => {
  const target = 'https://github.com/sweetcornna/SuperJLU-atlas/releases/tag/v2.1.0';
  const urls: string[] = [];
  const host = fakeHost(async req => {
    urls.push(req.url);
    return { status: urls.length === 1 ? 403 : 302, url: req.url, headers: urls.length === 1 ? [] : [['location', target]], body: '' };
  });
  host.info = async () => ({ platform: 'linux', appVersion: '2.0' }) as Awaited<ReturnType<typeof host.info>>;
  assert.deepEqual(await createUpdateModule({ host }).check(), { latest: '2.1.0', url: target, notes: '' });
  assert.equal(urls[1], 'https://github.com/sweetcornna/SuperJLU-atlas/releases/latest');
});
