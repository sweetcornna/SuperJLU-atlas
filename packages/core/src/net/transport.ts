import { isAllowed, isSchoolHost, upgradeSchoolUrl } from '../allowlist.ts';
import type { HostBridge, HostError, HttpRequest, HttpResponse } from '../host.ts';
import { NetworkError, SessionExpiredError } from '../internal.ts';
import type { RequestOptions, Response, Route, Site } from '../internal.ts';
import { canonicalUrl, isProxiedHost, isVpnHost, routeUrl, VPN_ORIGIN } from '../vpn/route.ts';
import type { CookieJar } from './cookies.ts';
import { timeoutError, within } from './deadline.ts';
import { decodeResponse, encodeBase64, enforceBodyLimit, responseFallback, responseHead } from './response.ts';
import { HTML_ACCEPT, isCasLogin, looksLikeLogin, looksLikeVpnLogin, siteFor } from './sites.ts';
import { requireEmapPermission } from './emap-policy.ts';
import type { EmapScope } from './emap-policy.ts';
import { parseUrl } from './url.ts';

export const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const DEFAULT_TIMEOUT = 25_000;
const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
const TEXT = new TextEncoder();
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export class CasRedirect extends SessionExpiredError {
  readonly login: URL;
  constructor(site: Site, login: URL) {
    super(site);
    this.login = login;
  }
}

export interface TransportOptions extends RequestOptions {
  maxBytes?: number;
  stopAtCas?: boolean;
  // CAS login posts navigate with GET on every redirect, including 307/308.
  casRedirect?: boolean;
  emapScope?: EmapScope;
  onRedirect?: (target: URL) => void;
}

export function mayReplay(method: HttpRequest['method'], url: URL, opts: RequestOptions): boolean {
  if (!(opts.idempotent ?? method !== 'POST')) return false;
  const raw = url.pathname.toLowerCase();
  let path = raw;
  try { path = decodeURIComponent(raw).toLowerCase(); } catch { /* Preserve malformed escapes as sent. */ }
  return !/recheckcode|mobilecode|logout|logoff|sendcode|\/bysc\.do(?:[;/]|$)|recalculat/.test(path) &&
    (method !== 'POST' || (!path.includes('/tpass/') &&
      !Object.keys(opts.form ?? {}).some(key => /^(?:rsa|password|wxcode|ticket)$/i.test(key)))) &&
    !Array.from(url.searchParams.keys()).some(key => key.toLowerCase() === 'ticket');
}

function hostError(error: unknown): Partial<HostError> {
  return error !== null && typeof error === 'object' ? error as Partial<HostError> : {};
}

function failure(error: unknown, url: URL, wire: URL, method: HttpRequest['method'], opts: RequestOptions): NetworkError {
  if (error instanceof NetworkError) return error;
  const { code, message } = hostError(error);
  const certificate = code === 'tls' && /cert|证书/i.test(message ?? '');
  const kind = code === 'timeout' ? 'timeout' : code === 'tls' ? 'tls' :
    /\bdns\b|ENOTFOUND|EAI_AGAIN|域名解析/i.test(message ?? '') ? 'dns' :
    code === 'denied' ? 'http' : 'offline';
  const messages = {
    timeout: '连接或响应超时，请稍后重试',
    tls: certificate ? 'HTTPS 证书校验失败，请检查系统时间及网络证书' : 'HTTPS 安全连接被异常中断（TLS/SSL），尚不能判断登录是否失效',
    dns: '域名解析失败，请检查当前网络',
    http: '宿主拒绝访问该地址',
    offline: '网络连接中断或服务器不可达，请稍后重试',
  };
  const stage = isCasLogin(url) ? method === 'POST' ?
    (opts.form?.WxCode === undefined ? '提交账号认证' : '提交二次认证验证码') : '获取统一认证页面' :
    url.hostname === 'iedu.jlu.edu.cn' ? '访问教务或完成认证回跳' : '连接学校服务';
  return new NetworkError(kind, `${stage}时，${messages[kind]}：${wire.hostname}:${wire.port || (wire.protocol === 'https:' ? 443 : 80)}。已保留本地数据。`);
}

function transient(error: unknown, result: NetworkError): boolean {
  const { code, message } = hostError(error);
  return result.kind === 'timeout' ||
    (code === 'network' && result.kind !== 'dns') ||
    (code === 'tls' && !/cert|证书/i.test(message ?? ''));
}

function locationFor(location: string, logical: URL, routed: URL, wire: URL): URL | null {
  let target = parseUrl(location, routed);
  if (!target) return null;
  // The simulator may emit an absolute URL to another mapped route.
  if (wire.origin !== routed.origin && target.origin === wire.origin) {
    const base = wire.pathname.slice(0, -(routed.hostname.length + routed.pathname.length));
    const mapped = target.pathname.startsWith(base) ? /^\/([^/]+)(\/.*)?$/.exec(target.pathname.slice(base.length - 1)) : null;
    if (mapped && isSchoolHost(mapped[1]!)) target = new URL(`https://${mapped[1]}${mapped[2] ?? '/'}${target.search}${target.hash}`);
  }
  if (routed.hostname !== logical.hostname && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(location)) {
    const relayed = canonicalUrl(target);
    if (relayed.hostname !== routed.hostname) return relayed;
    if (!/^\/(?:login|logout|logoff)(?:\/|$)/i.test(target.pathname)) target = parseUrl(location, logical) ?? target;
  }
  return canonicalUrl(target);
}

async function inspect(site: Site | undefined, initial: URL, final: URL, route: Route, response: Response, body: string, fallback: Awaited<ReturnType<typeof responseFallback>>): Promise<void> {
  const type = response.headers.get('content-type')?.[0]?.trim() ?? '';
  const html = !type || /^(?:text\/html|application\/xhtml(?:\+xml)?)\s*(?:;|$)/i.test(type);
  let text: string | undefined;
  const head = () => text ??= responseHead(body, type, fallback);
  if (route === 'webvpn' && isProxiedHost(initial.hostname) &&
      ((isVpnHost(final.hostname) && final.hostname !== initial.hostname) || (html && looksLikeVpnLogin(final, head())))) {
    throw new NetworkError('need-vpn', '应用内 WebVPN 会话不可用，请在「更多 → 登录」选择「校外 WebVPN」重新连接；教务登录和本地数据已保留。');
  }
  if (site && site !== 'college' && (response.status === 401 ||
      (response.status !== 403 && html && (await looksLikeLogin(final, head()) || (site === 'vpn' && looksLikeVpnLogin(final, head())))))) {
    throw new SessionExpiredError(site);
  }
}

export interface TransportConfig { simulatorBase?: string; }

export class Transport {
  #host: Pick<HostBridge, 'http' | 'info'>;
  #config: TransportConfig;
  #simulator?: Promise<string>;
  #requests = 0;
  #totalMs = 0;

  constructor(host: Pick<HostBridge, 'http' | 'info'>, config: TransportConfig = {}) {
    this.#host = host;
    this.#config = config;
  }

  stats(): { requests: number; totalMs: number } {
    return { requests: this.#requests, totalMs: this.#totalMs };
  }

  async #simulatorBase(): Promise<string> {
    const info = await this.#host.info();
    const base = parseUrl(this.#config.simulatorBase!);
    if (!info.debug || !base || !/^https?:$/.test(base.protocol) ||
        base.username || base.password || base.search || base.hash) {
      throw new NetworkError('http', '学校模拟器需要调试构建和有效的 HTTP 地址。');
    }
    return base.href.replace(/\/$/, '');
  }

  async #hop(request: HttpRequest, logical: URL, wire: URL, opts: TransportOptions, deadline: number): Promise<HttpResponse> {
    const mayRetry = request.method !== 'POST' && /(?:^|\.)jlu\.edu\.cn$/.test(logical.hostname) &&
      logical.protocol === 'https:' && mayReplay(request.method, logical, opts);
    for (let attempt = 0; ; attempt++) {
      const start = performance.now();
      if (deadline <= start) throw timeoutError();
      this.#requests++;
      let response: HttpResponse | undefined;
      try {
        const timeoutMs = Math.ceil(deadline - start);
        response = await within(this.#host.http.request({ ...request, timeoutMs }), timeoutMs);
        return response;
      } catch (error) {
        const mapped = failure(error, logical, wire, request.method, opts);
        const remaining = deadline - performance.now();
        if (attempt || !mayRetry || remaining < 1000 || !transient(error, mapped)) throw mapped;
      } finally {
        this.#totalMs += response?.timing?.totalMs ?? performance.now() - start;
      }
      const pause = Math.min(150, (deadline - performance.now()) / 10);
      await new Promise<void>(resolve => setTimeout(resolve, pause));
    }
  }

  async request(jar: CookieJar, route: Route, method: HttpRequest['method'], url: string, opts: TransportOptions = {}): Promise<Response> {
    const parsed = parseUrl(url);
    if (!parsed || !isAllowed(parsed)) throw new NetworkError('http', '该地址不在网络白名单中。');
    const initial = canonicalUrl(parsed);
    const site = opts.site ?? siteFor(initial);
    const deadline = performance.now() + (opts.timeoutMs ?? DEFAULT_TIMEOUT);
    const supplied = new Map<string, [string, string]>(Object.entries(opts.headers ?? {}).map(
      ([key, value]) => [key.toLowerCase(), [key, value]],
    ));
    supplied.delete('cookie');
    if (!supplied.has('accept')) supplied.set('accept', ['Accept', HTML_ACCEPT]);
    if (!supplied.has('accept-language')) supplied.set('accept-language', ['Accept-Language', 'zh-CN,zh;q=0.9,en;q=0.8']);
    if (!supplied.has('user-agent')) supplied.set('user-agent', ['User-Agent', USER_AGENT]);

    let body: string | undefined;
    if (opts.form !== undefined) {
      const form = new URLSearchParams();
      for (const [key, value] of Object.entries(opts.form)) form.append(key, String(value));
      body = encodeBase64(TEXT.encode(form.toString()));
      if (!supplied.has('content-type')) supplied.set('content-type', ['Content-Type', 'application/x-www-form-urlencoded']);
    } else if (opts.json !== undefined) {
      body = encodeBase64(TEXT.encode(JSON.stringify(opts.json)));
      if (!supplied.has('content-type')) supplied.set('content-type', ['Content-Type', 'application/json']);
    } else if (opts.body !== undefined) body = encodeBase64(opts.body);

    let current = initial;
    for (let hops = 0; ; hops++) {
      requireEmapPermission(method, current, opts.emapScope);
      const routed = routeUrl(current, route);
      if (!isAllowed(current) || !isAllowed(routed)) throw new NetworkError('http', '该地址不在网络白名单中。');
      let wire = routed;
      if (this.#config.simulatorBase && isSchoolHost(routed.hostname)) {
        const base = await within(this.#simulator ??= this.#simulatorBase(), deadline - performance.now());
        wire = new URL(`${base}/${routed.hostname}${routed.pathname}${routed.search}`);
      }

      const headers: [string, string][] = [];
      for (const [key, pair] of supplied) {
        if (routed.hostname !== current.hostname && key === 'origin') headers.push([pair[0], VPN_ORIGIN]);
        else if (routed.hostname !== current.hostname && key === 'referer') {
          const referer = parseUrl(pair[1]);
          headers.push([pair[0], referer ? routeUrl(referer, route).href : pair[1]]);
        } else headers.push(pair);
      }
      const cookie = jar.header(routed);
      if (cookie) headers.push(['Cookie', cookie]);
      const wireUrl = wire.href.split('#', 1)[0]!;
      const maxBytes = opts.maxBytes ?? MAX_RESPONSE_BYTES;
      const raw = await this.#hop({ method, url: wireUrl, headers, body, timeoutMs: 0, maxBytes }, current, wire, opts, deadline);
      enforceBodyLimit(raw, maxBytes);
      const fallback = globalThis.TextDecoder ? undefined : await responseFallback(raw.headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1]);
      const response = decodeResponse(raw, current.href, fallback);
      for (const line of response.headers.get('set-cookie') ?? []) jar.set(line, routed);
      const location = REDIRECTS.has(response.status) ? response.headers.get('location')?.[0] : undefined;
      if (!location || opts.followRedirects === false) {
        if (!opts.raw) await inspect(site, initial, current, route, response, raw.body, fallback);
        return response;
      }
      if (hops === 8) throw new NetworkError('http', '重定向超过 8 跳。', response.status);
      const next = locationFor(location, current, routed, wire);
      if (!next || !isAllowed(next)) throw new NetworkError('http', '重定向地址不在网络白名单中。', response.status);
      const target = upgradeSchoolUrl(next);
      if (!opts.raw && route === 'webvpn' && isProxiedHost(initial.hostname) &&
          (isVpnHost(target.hostname) || looksLikeVpnLogin(target, ''))) {
        throw new NetworkError('need-vpn', '应用内 WebVPN 会话不可用，请在「更多 → 登录」选择「校外 WebVPN」重新连接；教务登录和本地数据已保留。');
      }
      if (opts.stopAtCas && isCasLogin(target)) throw new CasRedirect(site ?? 'cas', target);
      opts.onRedirect?.(target);
      if (current.origin !== target.origin) {
        supplied.delete('authorization');
        supplied.delete('origin');
        supplied.delete('referer');
        if (opts.casRedirect) supplied.set('referer', ['Referer', current.origin + '/']);
      }
      if (method === 'POST') {
        if (!opts.casRedirect && (response.status === 307 || response.status === 308)) {
          if (current.origin !== target.origin || !mayReplay(method, current, opts) || !mayReplay(method, target, opts)) {
            throw new NetworkError('http', '服务器要求重新提交请求。', response.status);
          }
        } else {
          method = 'GET';
          body = undefined;
          supplied.delete('content-type');
          supplied.delete('content-length');
        }
      }
      current = target;
    }
  }
}
