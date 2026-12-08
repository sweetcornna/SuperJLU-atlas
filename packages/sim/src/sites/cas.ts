// 统一身份认证 CAS（cas.jlu.edu.cn/tpass，Neusoft TPASS）：登录页 lt/execution、rsa（strDec 校验）、图形码、
// recheckcode 发微信码（结果在 Set-Cookie recheck_mobile_error_info）、二次认证提交、TGC 单点登录、ST 票据、错密锁定。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strDec } from '../des.ts';
import { html, redirect, cookie, respond, esc, stripTicket, type SimRequest, type SimResponse } from '../http.ts';
import type { SimState, CasSession } from '../state.ts';

export interface CaptchaSample { file: string; label: string; bytes: Buffer }
export function loadCaptchas(fixtures: string): CaptchaSample[] {
  const dir = join(fixtures, 'captcha_solve');
  const labels = JSON.parse(readFileSync(join(dir, 'labels.json'), 'utf8')) as Record<string, string>;
  return Object.entries(labels).sort().map(([file, label]) => ({ file, label, bytes: readFileSync(join(dir, file)) }));
}

const CAS = 'https://cas.jlu.edu.cn';
function loginPage(s: CasSession, service: string, error = ''): string {
  const action = '/tpass/login' + (service ? '?service=' + encodeURIComponent(service) : '');
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>吉林大学统一身份认证平台</title>
<script type="text/javascript" src="/tpass/comm/js/des.js"></script><script type="text/javascript" src="/tpass/comm/js/login10.js"></script></head>
<body><div class="login-box"><h3>统一身份认证登录</h3>
<form id="loginForm" action="${esc(action)}" method="post">
<input id="un" type="text" placeholder="邮箱前缀"/><input id="pd" type="password" placeholder="密码"/>
<input type="hidden" id="rsa" name="rsa"/><input type="hidden" id="ul" name="ul"/><input type="hidden" id="pl" name="pl"/><input type="hidden" id="sl" name="sl"/>
<input type="hidden" id="lt" name="lt" value="${s.lt}"/>
<input type="hidden" name="execution" value="${s.execution}"/>
<input type="hidden" name="_eventId" value="submit"/>
<div id="errormsghide" class="${error ? 'script_red' : 'hide'}"><span id="errormsg">${error ? esc(error) : '请输入正确信息'}</span></div>
<a id="index_login_btn" href="javascript:void(0)">登 录</a></form></div></body></html>`;
}
function recheckPage(s: CasSession, service: string, error = ''): string {
  const action = '/tpass/login?service=' + encodeURIComponent(service);
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>二次认证</title></head>
<body><div class="recheck"><h3>二次认证</h3><p>为了您的账号安全，请输入图形验证码后获取微信验证码。</p>
<form id="recheckForm" action="${esc(action)}" method="post">
<img id="codeImage" src="/tpass/code" alt="图形验证码"/><input type="text" id="code" name="code"/>
<a id="getWxCode" href="javascript:void(0)" data-url="/tpass/recheckcode">获取微信验证码</a>
<input type="text" id="WxCode" name="WxCode"/>
<input type="hidden" id="lt" name="lt" value="${s.lt}"/>
<input type="hidden" name="execution" value="${s.execution}"/>
<input type="hidden" name="_eventId" value="submit"/>
<div id="errortip">${error ? esc(error) : ''}</div></form></div></body></html>`;
}

export class CasSite {
  private st: SimState; private captchas: CaptchaSample[];
  constructor(st: SimState, captchas: CaptchaSample[]) {
    this.st = st; this.captchas = captchas;}
  hosts = ['cas.jlu.edu.cn'];

  private session(req: SimRequest, create: boolean): { s: CasSession | undefined; set: [string, string][] } {
    const id = req.cookies['tpasssessionid'];
    let s = id ? this.st.cas.get(id) : undefined;
    const set: [string, string][] = [];
    if (!s && create) {
      s = { id: this.st.id('TPS'), lt: '', execution: 'e1s1', stage: 'login', created: Date.now() };
      this.st.cas.set(s.id, s);
      set.push(cookie('tpasssessionid', s.id, { path: '/tpass' }));
    }
    return { s, set };
  }
  private newLt(s: CasSession, stage: 'login' | '2fa') { s.lt = this.st.id('LT-', 26) + '-tpass'; s.execution = stage === '2fa' ? 'e1s2' : 'e1s1'; s.stage = stage; }
  private tgcUser(req: SimRequest): string | null {
    const t = req.cookies['CASTGC'];
    const g = t ? this.st.tgc.get(t) : undefined;
    if (!g) return null;
    if (Date.now() - g.at > this.st.opts.tgcTtlMs) { this.st.tgc.delete(t!); return null; }
    return g.user;
  }
  issueTicket(user: string, service: string): string {
    const st = this.st.id('ST-', 30) + '-tpass';
    this.st.tickets.set(st, { service: stripTicket(service), user, at: Date.now(), used: false });
    return st;
  }
  /** 业务站点回调时校验并消费票据（单次有效、10 s 内、service 一致）。 */
  consume(ticket: string, serviceUrl: string): string | null {
    const t = this.st.tickets.get(ticket);
    if (!t || t.used || Date.now() - t.at > 10_000) return null;
    t.used = true;
    const norm = (u: string) => { try { const x = new URL(u); return x.host + decodeURIComponent(x.pathname) + decodeURIComponent(x.search); } catch { return u; } };
    return norm(t.service) === norm(stripTicket(serviceUrl)) ? t.user : null;
  }
  private finish(user: string, service: string, s: CasSession | undefined, extra: [string, string][]): SimResponse {
    const tgt = this.st.id('TGT-', 32) + '-tpass';
    this.st.tgc.set(tgt, { user, at: Date.now() });
    if (s) { s.stage = 'done'; s.user = user; }
    const hs: [string, string][] = [...extra, cookie('CASTGC', tgt, { path: '/tpass' })];
    if (!service) return html('<html><body><h3>登录成功</h3></body></html>', 200, hs);
    const st = this.issueTicket(user, service);
    return redirect(service + (service.includes('?') ? '&' : '?') + 'ticket=' + st, 302, hs);
  }

  handle(req: SimRequest): SimResponse | null {
    const p = req.path;
    if (p === '/' || p === '/tpass' || p === '/tpass/') return redirect(CAS + '/tpass/login');
    if (p === '/tpass/login' && req.method !== 'POST') return this.getLogin(req);
    if (p === '/tpass/login' && req.method === 'POST') return this.postLogin(req);
    if (p === '/tpass/code') return this.code(req);
    if (p === '/tpass/recheckcode') return this.recheck(req);
    if (p === '/tpass/logout') {
      if (req.cookies['CASTGC']) this.st.tgc.delete(req.cookies['CASTGC']);
      return html('<html><body>已退出</body></html>', 200, [cookie('CASTGC', '', { path: '/tpass', maxAge: 0 })]);
    }
    if (p.startsWith('/tpass/comm/')) return respond(200, '/* static */', 'application/javascript');
    return null;
  }

  private getLogin(req: SimRequest): SimResponse {
    const service = req.query.get('service') ?? '';
    const user = this.tgcUser(req);
    if (user && service) return redirect(service + (service.includes('?') ? '&' : '?') + 'ticket=' + this.issueTicket(user, service));
    const { s, set } = this.session(req, true);
    this.newLt(s!, 'login'); s!.service = service;
    return html(loginPage(s!, service), 200, set);
  }

  private postLogin(req: SimRequest): SimResponse {
    const service = req.query.get('service') ?? '';
    const f = req.form;
    const { s, set } = this.session(req, true);
    if (f.get('rsa')) {
      if (!f.has('sl')) return html('<html><body><h1>HTTP Status 500 - Internal Server Error</h1></body></html>', 500);
      if (!s!.lt || f.get('lt') !== s!.lt || s!.stage !== 'login') { this.newLt(s!, 'login'); return html(loginPage(s!, service, '页面已过期，请重新登录'), 200, set); }
      let plain = '';
      try { plain = strDec(f.get('rsa')!, '1', '2', '3'); } catch { this.newLt(s!, 'login'); return html(loginPage(s!, service, '用户名或密码错误'), 200, set); }
      const ul = Number(f.get('ul')), pl = Number(f.get('pl'));
      const username = plain.slice(0, ul), password = plain.slice(ul, ul + pl), rest = plain.slice(ul + pl);
      const now = Date.now();
      const recent = (this.st.fails.get(username) ?? []).filter(t => now - t < this.st.opts.failWindowMs);
      if (recent.length >= this.st.opts.maxPasswordFails) { this.newLt(s!, 'login'); return html(loginPage(s!, service, '登录失败次数过多，请10分钟后再试'), 200, set); }
      const acct = this.st.account(username);
      if (rest !== s!.lt || !acct || acct.password !== password || !Number.isInteger(ul) || !Number.isInteger(pl)) {
        recent.push(now); this.st.fails.set(username, recent);
        this.newLt(s!, 'login');
        return html(loginPage(s!, service, '用户名或密码错误'), 200, set);
      }
      this.st.fails.delete(username);
      s!.user = username; s!.service = service;
      if (!acct.twoFactor) return this.finish(username, service, s, set);
      this.newLt(s!, '2fa'); s!.captcha = undefined; s!.wx = undefined;
      return html(recheckPage(s!, service), 200, set);
    }
    if (f.has('WxCode')) {
      if (!s || s.stage !== '2fa' || !s.user || f.get('lt') !== s.lt) {
        const { s: n, set: set2 } = this.session(req, true); this.newLt(n!, 'login');
        return html(loginPage(n!, service, '二次认证会话已失效，请重新登录'), 200, [...set, ...set2]);
      }
      const code = (f.get('code') ?? '').trim(), wx = (f.get('WxCode') ?? '').trim();
      const ok = !!s.captcha && code === s.captcha.label && !!s.wx && wx === s.wx.code && Date.now() - s.wx.at < this.st.opts.wechatTtlMs;
      if (!ok) {
        if (s.wx) s.wx.tries++;
        this.newLt(s, '2fa');
        return html(recheckPage(s, service || s.service || '', '验证码错误'), 200, set);
      }
      return this.finish(s.user, service || s.service || '', s, set);
    }
    if (s) this.newLt(s, 'login');
    return html(loginPage(s!, service, '请输入正确信息'), 200, set);
  }

  private code(req: SimRequest): SimResponse {
    const { s, set } = this.session(req, true);
    const sample = this.captchas[this.st.captchaRng.int(0, this.captchas.length - 1)]!;
    s!.captcha = { label: sample.label, file: sample.file, at: Date.now() };
    return respond(200, sample.bytes, 'image/jpeg', [...set, ['cache-control', 'no-cache']]);
  }

  private recheck(req: SimRequest): SimResponse {
    const { s } = this.session(req, false);
    const result = (v: string) => respond(200, '', 'text/plain;charset=UTF-8', [['set-cookie', `recheck_mobile_error_info=${v}; Path=/`]]);
    if (!s || s.stage !== '2fa' || !s.user) return result('get_session_error');
    const now = Date.now();
    if (s.lastSend && now - s.lastSend < this.st.opts.wechatCooldownMs && s.wx) return result('get_times_more');
    const code = (req.query.get('code') ?? '').trim();
    if (!s.captcha || code !== s.captcha.label) { s.captcha = undefined; return result('img_code_error'); }
    const wx = String(this.st.captchaRng.int(100000, 999999));
    s.wx = { code: wx, at: now, tries: 0 }; s.lastSend = now;
    this.st.wechatLog.push({ user: s.user, code: wx, at: now });
    return result('success');
  }
}
