export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  hostOnly: boolean;
  secure: boolean;
  expires: number | null; // Unix seconds, as in v1.
}

type LegacyCookie = Omit<Cookie, 'hostOnly' | 'path' | 'secure' | 'expires'> & {
  hostOnly?: boolean;
  path?: string;
  secure?: boolean;
  expires?: number | null;
};

const INVALID_FIELD = /[\x00-\x1f\x7f;]/;
const cookieEncoder = new TextEncoder();
const DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/;
const HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[\da-f:.]+\])$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Keep these suffixes in sync with the registrable domains covered by HOST_ALLOWLIST.
const SUFFIXES = new Set(['edu.cn', 'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'co.uk', 'github.io', 'githubusercontent.com']);

function validPair(name: string, value: string): boolean {
  return !!name && !name.includes('=') && !INVALID_FIELD.test(name) && !INVALID_FIELD.test(value) &&
    name.length + value.length <= 4096 &&
    (!/[^\x00-\x7f]/.test(name + value) || cookieEncoder.encode(name + value).length <= 4096);
}

function domainMatches(host: string, domain: string): boolean {
  return host === domain || (!/^\d+(?:\.\d+)+$/.test(host) && host.endsWith('.' + domain));
}

function pathMatches(target: string, path: string): boolean {
  return target === path || (target.startsWith(path) && (path.endsWith('/') || target[path.length] === '/'));
}

function cookieDate(value: string): number | null {
  let time: RegExpExecArray | null = null;
  let day: number | undefined;
  let month = -1;
  let year: number | undefined;
  for (const token of value.toLowerCase().split(/[\x09\x20-\x2f\x3b-\x40\x5b-\x60\x7b-\x7e]+/)) {
    const clock = /^(\d{1,2}):(\d{1,2}):(\d{1,2})$/.exec(token);
    const monthIndex = MONTHS.indexOf(token.slice(0, 3));
    if (!time && clock) time = clock;
    else if (day === undefined && /^\d{1,2}$/.test(token)) day = Number(token);
    else if (month < 0 && monthIndex >= 0) month = monthIndex;
    else if (year === undefined && /^\d{2,4}$/.test(token)) year = Number(token);
  }
  if (!time || day === undefined || day < 1 || day > 31 || month < 0 || year === undefined) return null;
  if (year < 100) year += year >= 70 ? 1900 : 2000;
  const [, hour, minute, second] = time.map(Number);
  if (year < 1601 || hour! > 23 || minute! > 59 || second! > 59) return null;
  const date = new Date(Date.UTC(year, month, day, hour, minute, second));
  return date.getUTCDate() === day ? date.getTime() / 1000 : null;
}

export function parseSetCookie(line: string, url: URL, nowMs = Date.now()): Cookie | null {
  const [pair, ...attributes] = line.split(';');
  const equal = pair!.indexOf('=');
  if (equal < 1 || /[\r\n]/.test(line)) return null;
  const trim = (s: string) => s.replace(/^[\t ]+|[\t ]+$/g, '');
  const name = trim(pair!.slice(0, equal));
  const value = trim(pair!.slice(equal + 1));
  if (!validPair(name, value)) return null;
  const host = url.hostname;
  let domain = host;
  let hostOnly = true;
  let path = url.pathname.slice(0, url.pathname.lastIndexOf('/')) || '/';
  let secure = false;
  let expires = null;
  let maxAge: number | undefined;
  for (const attribute of attributes) {
    const equal = attribute.indexOf('=');
    const key = (equal < 0 ? attribute : attribute.slice(0, equal)).trim().toLowerCase();
    const arg = equal < 0 ? '' : attribute.slice(equal + 1).trim();
    switch (key) {
      case 'domain': {
        if (!arg) break;
        const candidate = arg.toLowerCase().replace(/^\./, '');
        if (!DOMAIN.test(candidate) || SUFFIXES.has(candidate) || !domainMatches(host, candidate)) return null;
        domain = candidate;
        hostOnly = false;
        break;
      }
      case 'path':
        if (arg.startsWith('/')) path = arg;
        break;
      case 'secure':
        secure = true;
        break;
      case 'max-age':
        if (/^-?\d+$/.test(arg)) maxAge = Number(arg);
        break;
      case 'expires':
        expires = cookieDate(arg) ?? expires;
        break;
    }
  }
  if (secure && url.protocol !== 'https:') return null;
  if (maxAge !== undefined) expires = maxAge <= 0 ? 0 : nowMs / 1000 + Math.min(maxAge, 253402300799);
  return { name, value, domain, path, hostOnly, secure, expires };
}

function key(cookie: Pick<Cookie, 'domain' | 'path' | 'name'>): string {
  return cookie.domain + '\n' + cookie.path + '\n' + cookie.name;
}

export class CookieJar {
  #items = new Map<string, Cookie>();
  #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  #put(cookie: Cookie, now: number): void {
    const id = key(cookie);
    if (cookie.expires !== null && cookie.expires <= now) this.#items.delete(id);
    else this.#items.set(id, cookie);
  }

  set(line: string, url: string | URL): void {
    const now = this.#now();
    const target = typeof url === 'string' ? new URL(url) : url;
    const cookie = parseSetCookie(line, target, now);
    if (!cookie) return;
    if (target.protocol !== 'https:') {
      for (const existing of this.#active()) {
        if (existing.secure && existing.name === cookie.name && pathMatches(cookie.path, existing.path) &&
            (domainMatches(cookie.domain, existing.domain) || domainMatches(existing.domain, cookie.domain))) return;
      }
    }
    this.#put(cookie, now / 1000);
  }

  #active(): IterableIterator<Cookie> {
    const now = this.#now() / 1000;
    for (const [id, cookie] of this.#items) {
      if (cookie.expires !== null && cookie.expires <= now) this.#items.delete(id);
    }
    return this.#items.values();
  }

  #matching(url: string | URL): Cookie[] {
    const { hostname, pathname, protocol } = typeof url === 'string' ? new URL(url) : url;
    const cookies: Cookie[] = [];
    for (const cookie of this.#active()) {
      if ((cookie.hostOnly ? hostname === cookie.domain : domainMatches(hostname, cookie.domain)) &&
          (!cookie.secure || protocol === 'https:') && pathMatches(pathname, cookie.path)) cookies.push(cookie);
    }
    return cookies.sort((a, b) => b.path.length - a.path.length);
  }

  header(url: string | URL): string {
    return this.#matching(url).map(cookie => cookie.name + '=' + cookie.value).join('; ');
  }

  get(name: string, url: string | URL): string | undefined {
    return this.#matching(url).find(cookie => cookie.name === name)?.value;
  }

  remove(predicate: (cookie: Cookie) => boolean): void {
    for (const [id, cookie] of this.#items) {
      if (predicate(cookie)) this.#items.delete(id);
    }
  }

  serialize(): { cookies: Cookie[] } {
    return { cookies: Array.from(this.#active(), cookie => ({ ...cookie })) };
  }

  // v1 stored epoch seconds, a leading dot for domain cookies, and no hostOnly bit.
  import(data: unknown): void {
    const items = Array.isArray(data) ? data : (data as { cookies?: unknown } | null)?.cookies;
    if (!Array.isArray(items)) return;
    const now = this.#now() / 1000;
    for (const entry of items as (LegacyCookie | null)[]) {
      if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string' ||
          typeof entry.domain !== 'string' || !validPair(entry.name, entry.value)) continue;
      const domain = entry.domain.toLowerCase().replace(/^\./, '');
      const hostOnly = typeof entry.hostOnly === 'boolean' ? entry.hostOnly : !entry.domain.startsWith('.');
      if (!(hostOnly ? HOST.test(domain) : DOMAIN.test(domain) && !SUFFIXES.has(domain))) continue;
      const path = typeof entry.path === 'string' && entry.path.startsWith('/') ? entry.path : '/';
      this.#put({
        name: entry.name, value: entry.value, domain, path,
        hostOnly,
        secure: entry.secure === true,
        expires: typeof entry.expires === 'number' && Number.isFinite(entry.expires) ? entry.expires : null,
      }, now);
    }
  }
}
