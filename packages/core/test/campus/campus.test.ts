import assert from 'node:assert/strict';
import test from 'node:test';
import { createCampusModule } from '../../src/campus/index.ts';
import { fakeClient, response } from '../network/fake.ts';

const fakeBrowserVpn = (url: string) => 'https://vpn.jlu.edu.cn/https/test' + new URL(url).pathname + new URL(url).search;

test('免登只向 CAS 请求一次，票据交给外部浏览器；校外校园入口转 WebVPN', async () => {
  let requests = 0;
  const client = fakeClient({
    route: 'webvpn',
    async request(method, url, opts) {
      requests++;
      assert.equal(method, 'GET');
      assert.equal(opts?.followRedirects, false);
      assert.equal(opts?.idempotent, false);
      const login = new URL(url);
      assert.equal(login.origin, 'https://cas.jlu.edu.cn');
      const service = new URL(login.searchParams.get('service')!);
      service.searchParams.set('ticket', 'ST-mock');
      return response('', url, 302, [['location', [service.href]]]);
    },
  });
  const campus = createCampusModule({ client, browserVpnUrl: fakeBrowserVpn });
  assert.deepEqual(campus.links().map(x => x.id), ['jwxt', 'pay', 'xsxk', 'ilearn', 'vpn', 'lib']);
  const j = await campus.jump('jwxt');
  assert.equal(j.viaVpn, true);
  assert.equal(new URL(j.url).searchParams.get('ticket'), 'ST-mock');
  assert.equal((await campus.jump('pay')).viaVpn, true);
  const ilearn = await campus.jump('ilearn');
  assert.equal(ilearn.viaVpn, true, 'REV2-11');
  assert.equal(new URL(ilearn.url).host, 'vpn.jlu.edu.cn');
  assert.equal(new URL(ilearn.url).searchParams.get('ticket'), 'ST-mock');
  const vpn = await campus.jump('vpn');
  assert.equal(vpn.viaVpn, false);
  assert.equal(new URL(vpn.url).searchParams.get('cas_login'), 'true');
  assert.equal(requests, 3);
});

test('CAS 回调必须落在原服务，且只有一张票', async () => {
  for (const location of ['https://evil.example/?ticket=ST-a',
    'https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do?ticket=ST-a&ticket=ST-b']) {
    const client = fakeClient({ request: async (_, url) => response('', url, 302, [['location', [location]]]) });
    await assert.rejects(createCampusModule({ client, browserVpnUrl: fakeBrowserVpn }).jump('jwxt'));
  }
});
