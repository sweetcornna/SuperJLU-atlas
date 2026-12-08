import type { SessionState } from '../api.ts';
import type { Response, Route, SchoolClient } from '../internal.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../internal.ts';
import type { Sessions } from '../auth/sessions.ts';
import { isVpnHost, routeUrl, VPN_SERVICE } from '../vpn/route.ts';
import type { CookieJar } from './cookies.ts';
import { CAS_SERVICE, IEDU_ORIGIN, PORTAL, casLoginUrl, emapIndex, looksLikeLogin, siteFor } from './sites.ts';
import { CasRedirect, mayReplay, Transport } from './transport.ts';
import type { TransportOptions } from './transport.ts';
import { requireEmapPermission, roomMetaGet } from './emap-policy.ts';
import { parseUrl } from './url.ts';

export class NetworkClient implements SchoolClient {
  #transport: Transport;
  #sessions: Sessions;
  #refreshing = new WeakMap<CookieJar, Promise<boolean>>();
  #expired = new WeakSet<CookieJar>();
  #entries = new WeakMap<CookieJar, Map<string, { pending: Promise<void>; cookie?: string }>>();

  constructor(transport: Transport, sessions: Sessions) {
    this.#transport = transport;
    this.#sessions = sessions;
  }

  get route(): Route { return this.#sessions.route; }
  rewrite(url: string): string { return routeUrl(url, this.route).href; }
  stats() { return this.#transport.stats(); }

  request(method: 'GET' | 'POST', url: string, opts: TransportOptions = {}): Promise<Response> {
    return this.#request(method, url, opts);
  }

  async #request(method: 'GET' | 'POST', url: string, opts: TransportOptions, prepare?: () => Promise<void>): Promise<Response> {
    const route = this.route;
    const epoch = this.#sessions.epoch, fence = this.#sessions.fence('jwxt'), vpnFence = this.#sessions.fence('vpn');
    const jar = this.#sessions.jar(route);
    const parsed = parseUrl(url);
    if (!parsed) throw new NetworkError('http', '该地址不在网络白名单中。');
    const original = routeUrl(parsed, 'direct');
    const site = opts.site ?? siteFor(original);
    const recover = site === 'jwxt' && !opts.raw && opts.followRedirects !== false;
    const send = async (current: CookieJar, stopAtCas: boolean) => {
      const response = await this.#transport.request(current, route, method, url, { ...opts, stopAtCas });
      if (site && site !== 'college' && epoch !== this.#sessions.epoch) throw new SessionExpiredError(site);
      return response;
    };
    try {
      return await send(jar, recover);
    } catch (error) {
      if (error instanceof NetworkError && error.kind === 'need-vpn' && epoch === this.#sessions.epoch) {
        await this.#sessions.markVpnExpired(vpnFence);
      }
      if (!(error instanceof SessionExpiredError) || !recover || epoch !== this.#sessions.epoch) throw error;
      if (!mayReplay(method, original, opts)) throw error;
      const service = error instanceof CasRedirect ? parseUrl(error.login.searchParams.get('service') ?? '') : null;
      const target = service?.origin === IEDU_ORIGIN && !service.username && !service.password
        ? service.href : CAS_SERVICE;
      if (!await this.#refresh(route, jar, epoch, target, fence, vpnFence) || epoch !== this.#sessions.epoch) throw error;
      await prepare?.();
      if (epoch !== this.#sessions.epoch) throw error;
      return send(this.#sessions.jar(route), false);
    }
  }

  #refresh(route: Route, stale: CookieJar, epoch: number, service: string, fence?: string, vpnFence?: string): Promise<boolean> {
    if (this.#sessions.jar(route) !== stale) return Promise.resolve(true);
    if (this.#expired.has(stale)) return Promise.resolve(false);
    const active = this.#refreshing.get(stale);
    if (active) return active;
    const pending = this.#exchange(route, stale, epoch, service, fence, vpnFence).finally(() => this.#refreshing.delete(stale));
    this.#refreshing.set(stale, pending);
    return pending;
  }

  async #exchange(route: Route, stale: CookieJar, epoch: number, service: string, fence?: string, vpnFence?: string): Promise<boolean> {
    const jar = this.#sessions.newJar();
    jar.import(stale.serialize());
    this.#sessions.withCas(jar);
    if (this.#sessions.hasCas(jar)) {
      const reply = await this.#transport.request(jar, route, 'GET', casLoginUrl(service), {
        raw: true, headers: { Accept: 'text/html,*/*' },
      });
      if (epoch !== this.#sessions.epoch || this.#sessions.jar(route) !== stale) return false;
      const final = new URL(reply.url);
      if (reply.status === 429 || reply.status >= 500) {
        throw new NetworkError('http', `统一认证 HTTP ${reply.status}`, reply.status);
      }
      if (siteFor(final) === 'cas' && reply.status === 200) {
        const { readLoginPage, schoolFault } = await import('../auth/html.ts');
        const html = reply.text();
        const page = readLoginPage(html);
        if (schoolFault(page.message)) throw new NetworkError('http', page.message, reply.status);
        if (!page.loginForm && !page.fields.has('lt') && schoolFault(html)) {
          throw new NetworkError('http', '统一认证中心异常，请稍后再试', reply.status);
        }
      }
      if (route === 'webvpn' && (isVpnHost(final.hostname) || final.searchParams.get('service') === VPN_SERVICE)) {
        await this.#sessions.markVpnExpired(vpnFence);
        throw new NetworkError('need-vpn', '应用内 WebVPN 会话不可用，请重新连接。');
      }
      if (final.origin === IEDU_ORIGIN && reply.status === 200 && !await looksLikeLogin(final, reply.text())) {
        return this.#sessions.refreshed(route, jar, fence);
      }
    }
    this.#expired.add(stale);
    await this.#sessions.markExpired(route, fence);
    return false;
  }

  async #openApp(app: string, route: Route): Promise<void> {
    const entry = emapIndex(app);
    const emapScope = app === 'kxjas' ? 'rooms-entry' as const : undefined;
    const opts = { site: 'jwxt' as const, emapScope, headers: { Referer: PORTAL, 'Upgrade-Insecure-Requests': '1' } };
    const result = await this.#request('GET', entry, opts);
    if (result.status !== 200 || new URL(result.url).origin !== IEDU_ORIGIN) {
      throw new NetworkError('http', `打开教务应用入口 HTTP ${result.status}`, result.status);
    }
    const current = this.#sessions.jar(route);
    if (!current.get('_WEU', routeUrl(entry, route))) {
      await this.#transport.request(current, route, 'GET', PORTAL, {
        site: 'jwxt', emapScope, stopAtCas: emapScope !== undefined, headers: { Referer: entry, Accept: 'text/html,*/*' },
      });
    }
  }

  #enterApp(app: string): Promise<void> {
    const route = this.route;
    const jar = this.#sessions.jar(route);
    const entry = emapIndex(app);
    const url = routeUrl(entry, route);
    let apps = this.#entries.get(jar);
    if (!apps) this.#entries.set(jar, apps = new Map());
    const active = apps.get(app);
    if (active && (active.cookie === undefined || active.cookie === jar.get('_WEU', url))) return active.pending;
    const record: { pending: Promise<void>; cookie?: string } = {
      pending: this.#openApp(app, route).then(() => {
        record.cookie = jar.get('_WEU', url);
        if (!record.cookie) apps.delete(app);
      }, error => { apps.delete(app); throw error; }),
    };
    apps.set(app, record);
    return record.pending;
  }

  async emap<T = unknown>(app: string, path: string, form: Record<string, string | number> = {}): Promise<T> {
    if (!/^[\w-]+$/.test(app)) throw new ParseError('emap', '教务应用名无效');
    const target = new URL(path, IEDU_ORIGIN + '/jwapp/sys/' + app + '/');
    if (target.origin !== IEDU_ORIGIN || !target.pathname.startsWith('/jwapp/sys/')) {
      throw new ParseError('emap', '教务模块路径无效');
    }
    const isRoomMetaGet = app === 'kxjas' && target.pathname + target.search === roomMetaGet;
    const method = isRoomMetaGet ? 'GET' : 'POST';
    const scope = isRoomMetaGet ? 'rooms-meta' : app === 'kxjas' ? 'rooms' : undefined;
    requireEmapPermission(method, target, scope);
    const epoch = this.#sessions.epoch;
    await this.#enterApp(app);
    if (epoch !== this.#sessions.epoch) throw new SessionExpiredError('jwxt');
    const reply = await this.#request(method, target.href, {
      form: isRoomMetaGet ? undefined : form,
      emapScope: scope,
      site: 'jwxt',
      idempotent: true, // Read-only module calls may resume after an expired session was replaced.
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: emapIndex(app),
        Origin: IEDU_ORIGIN,
      },
    }, () => this.#enterApp(app));
    if (reply.status !== 200) throw new NetworkError('http', `教务模块 HTTP ${reply.status}`, reply.status);
    try {
      return reply.json<T>();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new ParseError(target.pathname, '教务模块返回非 JSON 数据');
    }
  }

  async check(): Promise<SessionState> {
    const route = this.route;
    const jar = this.#sessions.jar(route);
    if (this.#sessions.state === 'none' && !this.#sessions.hasCas(jar)) return 'none';
    const epoch = this.#sessions.epoch, fence = this.#sessions.fence('jwxt');
    try {
      const reply = await this.request('GET', emapIndex('wdkb'), { site: 'jwxt' });
      if (reply.status !== 200 || new URL(reply.url).origin !== IEDU_ORIGIN) {
        throw new NetworkError('http', `教务会话检查 HTTP ${reply.status}`, reply.status);
      }
    } catch (error) {
      if (epoch !== this.#sessions.epoch || !(error instanceof SessionExpiredError)) throw error;
      await this.#sessions.markExpired(route, fence);
      return this.#sessions.state;
    }
    if (epoch !== this.#sessions.epoch || !await this.#sessions.refreshed(route, this.#sessions.jar(route), fence)) {
      throw new SessionExpiredError('jwxt', '会话已切换，请重新检查');
    }
    return this.#sessions.state;
  }
}
