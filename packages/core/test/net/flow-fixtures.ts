import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalUrl } from '../../src/vpn/route.ts';
import { strEnc } from '../../src/crypto/des.ts';
import type { HostBridge, HttpRequest, HttpResponse } from '../../src/host.ts';
import type { Persist } from '../../src/internal.ts';
import { fixtureRoot, recordedImage } from '../captcha/fixture.ts';

const IEDU = 'https://iedu.jlu.edu.cn';
const CAS = 'https://cas.jlu.edu.cn/tpass/login';
const VPN = 'https://vpn.jlu.edu.cn';
const FIRST = '<form action="/tpass/login" id="loginForm"><input value="LT-0" name="lt"><input name="rememberMe"></form>';
const SECOND = (lt: string) => `二次认证<input id="lt" value="${lt}"><input name="execution" value="e1s2"><input name="WxCode">`;
const JPEG = readFileSync(new URL('0000.jpg', fixtureRoot));

export function memoryPersist(values = new Map<string, unknown>()): Persist {
  return {
    async get<T>(name: string) { return (structuredClone(values.get(name)) ?? null) as T | null; },
    async set(name, value) { values.set(name, structuredClone(value)); },
    async delete(name) { values.delete(name); },
  };
}

export function createFixtureServer(debug = true, usernames = ['student']) {
  const requests: HttpRequest[] = [];
  const storage = new Map<string, any>();
  let ticket = 0;
  const tickets = new Map<string, string>();
  let owner = usernames[0]!;
  const owned = usernames.length > 1;
  const sessionCookie = (name: string) => 'edu-' + generation + (owned ? '-' + name : '');
  let generation = 0;
  let webvpn = false;
  let portal = false;
  let exchanges = 0;
  let lastService = IEDU + '/';
  const headers = (request: HttpRequest) => Object.fromEntries(request.headers.map(([name, value]) => [name.toLowerCase(), value]));
  const fake = {
    requests, storage, persist: memoryPersist(storage),
    get exchanges() { return exchanges; },
    otpSubmissions: 0,
    captchaFetches: 0,
    sends: 0,
    acceptedPassword: 'good',
    allowCas: true,
    requireSecondFactor: true,
    failTicketCallback: false,
    sendResult: 'img_code_error',
    rejectSends: false,
    rejectCaptcha: false,
    expiredJwxtAsHtml: false,
    invalidateJwxt() { generation++; },
    host: {
      info: async () => ({ debug }) as Awaited<ReturnType<HostBridge['info']>>,
      image: recordedImage,
      http: { request: async (request: HttpRequest): Promise<HttpResponse> => {
        requests.push(request);
        const wire = new URL(request.url);
        const pathMapping = /^\/(?:sim\/)?([^/]+)(\/.*)$/.exec(wire.pathname);
        const school = wire.hostname === '127.0.0.1' && pathMapping
          ? new URL(`https://${pathMapping[1]}${pathMapping[2]}${wire.search}`) : wire;
        const url = canonicalUrl(school);
        const cookie = headers(request).cookie ?? '';
        function reply(status: number, body: string | Uint8Array, hdr: HttpResponse['headers'] = []): HttpResponse {
          return {
            status, headers: hdr, url: request.url, body: Buffer.from(body).toString('base64'),
            timing: { totalMs: 0.5 },
          };
        }
        function redirect(location: string, cookie?: string) {
          return reply(302, '', [['location', location], ...(cookie ? [['set-cookie', cookie] as [string, string]] : [])]);
        }
        function issue(service: string, cookie?: string, username = owner): HttpResponse {
          const destination = new URL(service);
          const token = 'ST-' + ++ticket;
          tickets.set(token, username);
          destination.searchParams.set('ticket', token);
          return redirect(destination.href, cookie);
        }

        if (url.href.startsWith(CAS)) {
          if (request.method === 'GET') {
            lastService = url.searchParams.get('service') ?? IEDU + '/';
            if (cookie.includes('CASTGC=login') && fake.allowCas) {
              exchanges++;
              return issue(lastService, undefined, owned ? /CASTGC=login-(\w+)/.exec(cookie)?.[1] : owner);
            }
            return reply(200, FIRST, [['set-cookie', 'CASID=challenge; Path=/tpass; Secure']]);
          }
          assert.match(cookie, /CASID=challenge/);
          const form = new URLSearchParams(Buffer.from(request.body!, 'base64').toString());
          if (form.has('WxCode')) {
            fake.otpSubmissions++;
            assert.equal(form.get('code'), '7875');
            if (form.get('WxCode') !== '123456') return reply(200, '验证码错误' + SECOND('LT-2'));
            if (!owned && fake.otpSubmissions > 1) assert.equal(form.get('lt'), 'LT-2');
            return issue(lastService, 'CASTGC=login' + (owned ? '-' + owner : '') + '; Path=/tpass; Secure');
          }
          assert.equal(form.get('pl'), String(fake.acceptedPassword.length));
          const username = usernames.find(candidate => form.get('rsa') === strEnc(candidate + fake.acceptedPassword + 'LT-0'));
          assert.ok(username);
          assert.equal(form.get('ul'), String(username.length));
          assert.equal(form.get('sl'), '0');
          owner = username;
          assert.equal(form.get('rememberMe'), 'true');
          if (fake.requireSecondFactor) return reply(200, SECOND('LT-1'));
          return issue(lastService, 'CASTGC=login' + (owned ? '-' + owner : '') + '; Path=/tpass; Secure');
        }

        if (url.pathname === '/tpass/code' && url.hostname === 'cas.jlu.edu.cn') {
          fake.captchaFetches++;
          assert.match(cookie, /CASID=challenge/);
          return reply(200, JPEG, [['content-type', 'image/jpeg']]);
        }
        if (url.pathname === '/tpass/recheckcode' && url.hostname === 'cas.jlu.edu.cn') {
          fake.sends++;
          if (fake.rejectSends) throw { code: 'network', message: 'Synthetic disconnection after send' };
          assert.equal(url.searchParams.get('code'), '7875');
          assert.match(cookie, /recheck_djsendtime=\d+/);
          const value = fake.rejectCaptcha ? 'img_code_error' : fake.sendResult;
          if (value === 'img_code_error') fake.sendResult = 'success';
          return reply(200, '', [['set-cookie', `recheck_mobile_error_info=${value}; Path=/tpass`]]);
        }

        if (url.origin === IEDU) {
          const viaVpn = school.hostname !== url.hostname;
          if (viaVpn && !cookie.includes('VPN=ok')) return redirect(VPN + '/login');
          if (url.searchParams.has('ticket')) {
            const ticket = url.searchParams.get('ticket')!;
            const username = tickets.get(ticket);
            assert.ok(username && tickets.delete(ticket), 'single-use ticket consumed exactly once');
            if (fake.failTicketCallback && !viaVpn) throw { code: 'network', message: 'Synthetic callback failure' };
            url.searchParams.delete('ticket');
            return redirect(url.href, `JSESSIONID=${sessionCookie(username)}; Path=/; Secure`);
          }
          const cas = CAS + '?service=' + encodeURIComponent(url.href);
          if (!usernames.some(username => cookie.includes(`JSESSIONID=${sessionCookie(username)}`))) {
            if (fake.expiredJwxtAsHtml && request.method === 'POST') return reply(200, '<form id="loginForm"><input type=password>');
            return redirect(cas);
          }
          if (url.pathname.includes('index.do')) {
            return reply(200, '业务入口', [['set-cookie', '_WEU=app; Path=/; Secure']]);
          }
          if (request.method === 'POST') {
            assert.match(cookie, /_WEU=app/);
            assert.equal(headers(request)['x-requested-with'], 'XMLHttpRequest');
            assert.equal(headers(request).origin, viaVpn ? VPN : IEDU);
            if (owned && url.pathname.endsWith('/xscjcx.do')) {
              const username = usernames.find(name => cookie.includes(`JSESSIONID=${sessionCookie(name)}`));
              return reply(200, JSON.stringify({ code: '0', datas: { xscjcx: { rows: [{
                KCM: username + ':school', XF: 2, ZCJ: 94, XNXQDM: '2026-2027-1',
              }] } } }), [['content-type', 'application/json']]);
            }
            return reply(200, '{"code":"0","datas":{"data":{"rows":[{"value":"ok"}]}}}', [['content-type', 'application/json']]);
          }
          return reply(200, '教务门户');
        }

        if (url.origin === VPN) {
          if (url.pathname === '/login' && url.searchParams.has('ticket')) {
            assert.ok(tickets.delete(url.searchParams.get('ticket')!));
            webvpn = true;
            return redirect('/', 'VPN=ok; Path=/; Secure');
          }
          if (url.pathname === '/') {
            portal = true;
            return webvpn && cookie.includes('VPN=ok')
              ? reply(200, '资源门户')
              : redirect(VPN + '/login');
          }
          return reply(200, '统一身份认证登录');
        }
        throw new Error('Unexpected fake-host request ' + url.origin + url.pathname);
      } },
    },
    get confirmedVpn() { return portal && webvpn; },
  };
  return fake;
}
