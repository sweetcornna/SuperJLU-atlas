import type { SessionState } from '../api.ts';
import type { Persist, Route } from '../internal.ts';
import { isVpnHost } from '../vpn/route.ts';
import type { Cookie } from '../net/cookies.ts';
import { CookieJar } from '../net/cookies.ts';
import { CAS_LOGIN } from '../net/sites.ts';

type SavedJar = ReturnType<CookieJar['serialize']>;
interface RouteRecord extends SavedJar { username?: string; state?: Exclude<SessionState, 'checking'>; }
interface SessionRecord {
  version: 2;
  route: Route;
  direct?: RouteRecord;
  webvpn?: RouteRecord;
}
interface Slot {
  jar: CookieJar;
  state: Exclude<SessionState, 'checking'>;
  username?: string;
}

const isCas = (cookie: Cookie) => cookie.domain === 'cas.jlu.edu.cn';
const isVpn = (cookie: Cookie) => isVpnHost(cookie.domain);
const isBusiness = (cookie: Cookie) => !isCas(cookie) && !isVpn(cookie);

export class Sessions {
  #persist: Persist;
  #now: () => number;
  #slots: Record<Route, Slot>;
  #cas: CookieJar;
  #casUsername?: string;
  #vpn: CookieJar;
  #vpnExpired = false;
  #route: Route = 'direct';
  #epoch = 0;
  #writes: Promise<void> = Promise.resolve();

  constructor(persist: Persist, now: () => number) {
    this.#persist = persist;
    this.#now = now;
    this.#slots = { direct: this.#empty(), webvpn: this.#empty() };
    this.#cas = this.newJar();
    this.#vpn = this.newJar();
  }

  get route(): Route { return this.#route; }
  get epoch(): number { return this.#epoch; }
  get username(): string | undefined { return this.#slots[this.#route].username; }
  get casUsername(): string | undefined { return this.#casUsername; }
  get state(): SessionState { return this.#slots[this.#route].state; }
  get vpnState(): SessionState { return this.#vpnExpired ? 'expired' : this.#vpn.serialize().cookies.length ? 'ok' : 'none'; }

  newJar(): CookieJar { return new CookieJar(this.#now); }

  #empty(): Slot { return { jar: this.newJar(), state: 'none' }; }

  jar(route: Route): CookieJar { return this.#slots[route].jar; }

  withCas(jar = this.newJar()): CookieJar {
    jar.import(this.#cas.serialize());
    return jar;
  }

  hasCas(jar: CookieJar): boolean {
    return jar.header(CAS_LOGIN) !== '';
  }

  async restore(route?: Route): Promise<void> {
    const [saved, cas, vpn] = await Promise.all([
      this.#persist.get<SessionRecord | SavedJar>('session'),
      this.#persist.get<RouteRecord>('session-cas'),
      this.#persist.get<RouteRecord>('session-vpn'),
    ]);
    const v2 = saved && 'version' in saved && saved.version === 2 ? saved : null;
    this.#route = route ?? v2?.route ?? 'direct';
    for (const key of ['direct', 'webvpn'] as const) {
      const record = v2 ? v2[key] : key === this.#route ? saved : null;
      const jar = this.newJar();
      jar.import(record);
      const username = record && 'username' in record && typeof record.username === 'string' ? record.username : undefined;
      this.#slots[key] = {
        jar,
        state: v2?.[key]?.state ?? (jar.serialize().cookies.length || username ? 'ok' : 'none'),
        username,
      };
    }
    const legacy = this.jar(this.#route).serialize().cookies;
    this.#cas = this.newJar();
    this.#casUsername = cas?.username ?? this.username;
    this.#cas.import(legacy.filter(isCas));
    this.#cas.import(cas);
    this.#cas.remove(cookie => !isCas(cookie));
    this.#vpn = this.newJar();
    this.#vpn.import(legacy.filter(isVpn));
    this.#vpn.import(vpn);
    this.#vpn.remove(cookie => !isVpn(cookie));
    this.#vpnExpired = vpn?.state === 'expired';
    this.#syncCookies();
    this.#epoch++;
  }

  #syncCookies(): void {
    for (const route of ['direct', 'webvpn'] as const) {
      const jar = this.jar(route);
      jar.remove(cookie => !isBusiness(cookie));
      this.withCas(jar);
      if (route === 'webvpn') jar.import(this.#vpn.serialize());
    }
  }

  #records(): [string, RouteRecord | SessionRecord | null][] {
    const saved: SessionRecord = { version: 2, route: this.#route };
    for (const route of ['direct', 'webvpn'] as const) {
      const { jar, state, username } = this.#slots[route];
      const cookies = jar.serialize().cookies.filter(isBusiness);
      if (state !== 'none' || cookies.length || username) saved[route] = { cookies, username, state };
    }
    const cas = this.#cas.serialize();
    const vpn = this.#vpn.serialize();
    return [
      ['session', saved.direct || saved.webvpn || this.#route === 'webvpn' ? saved : null],
      ['session-cas', cas.cookies.length ? { ...cas, username: this.#casUsername } : null],
      ['session-vpn', vpn.cookies.length || this.#vpnExpired ? { ...vpn, state: this.#vpnExpired ? 'expired' : 'ok' } : null],
    ];
  }

  save(): Promise<void> {
    const records = this.#records();
    const result = this.#writes.then(async () => {
      for (const [name, value] of records) {
        if (value === null) await this.#persist.delete(name);
        else await this.#persist.set(name, value);
      }
    });
    this.#writes = result.catch(() => {});
    return result;
  }

  async setRoute(route: Route): Promise<void> {
    if (this.#route === route) return;
    this.#route = route;
    this.#epoch++;
    await this.save();
  }

  async markExpired(route: Route): Promise<void> {
    if (this.#slots[route].state === 'expired') return;
    this.#slots[route].state = 'expired';
    await this.save();
  }

  async markVpnExpired(): Promise<void> {
    if (this.#vpnExpired) return;
    this.#vpnExpired = true;
    await this.save();
  }

  async saveCas(jar: CookieJar, username: string): Promise<void> {
    const cookies = jar.serialize().cookies.filter(isCas);
    if (!cookies.length) return;
    if (username !== this.#casUsername) {
      this.#slots = { direct: this.#empty(), webvpn: this.#empty() };
      this.#vpn = this.newJar();
      this.#vpnExpired = false;
      this.#epoch++;
    }
    this.#cas = this.newJar();
    this.#casUsername = username;
    this.#cas.import(cookies);
    this.#syncCookies();
    // A completed OTP can establish a CAS session even if its business callback fails.
    await this.save();
  }

  async acceptLogin(route: Route, jar: CookieJar, username?: string, validateJwxt = true): Promise<void> {
    const previous = {
      slots: { ...this.#slots }, cas: this.#cas, casUsername: this.#casUsername,
      vpn: this.#vpn, vpnExpired: this.#vpnExpired, route: this.#route,
    };
    const other = route === 'direct' ? 'webvpn' : 'direct';
    const known = this.#slots[other].username;
    if (username && username !== known) {
      this.#slots[other] = this.#empty();
      if (route === 'direct') {
        this.#vpn = this.newJar();
        this.#vpnExpired = false;
      }
    }
    this.#slots[route] = { jar, state: validateJwxt ? 'ok' : 'none', username };
    this.#cas = this.newJar();
    this.#casUsername = username;
    this.#cas.import(jar.serialize().cookies.filter(isCas));
    if (route === 'webvpn') {
      this.#vpn = this.newJar();
      this.#vpn.import(jar.serialize().cookies.filter(isVpn));
      this.#vpnExpired = false;
    }
    this.#route = route;
    const epoch = ++this.#epoch;
    this.#syncCookies();
    try {
      await this.save();
    } catch (error) {
      if (this.#epoch === epoch) {
        this.#slots = previous.slots;
        this.#cas = previous.cas;
        this.#casUsername = previous.casUsername;
        this.#vpn = previous.vpn;
        this.#vpnExpired = previous.vpnExpired;
        this.#route = previous.route;
        this.#epoch++;
        this.#syncCookies();
      }
      throw error;
    }
  }

  async refreshed(route: Route, jar: CookieJar): Promise<void> {
    this.#slots[route] = { ...this.#slots[route], jar, state: 'ok' };
    this.#cas = this.newJar();
    this.#cas.import(jar.serialize().cookies.filter(isCas));
    if (route === 'webvpn') {
      this.#vpn = this.newJar();
      this.#vpn.import(jar.serialize().cookies.filter(isVpn));
      this.#vpnExpired = false;
    }
    this.#syncCookies();
    await this.save();
  }

  async clear(): Promise<void> {
    this.#slots = { direct: this.#empty(), webvpn: this.#empty() };
    this.#cas = this.newJar();
    this.#casUsername = undefined;
    this.#vpn = this.newJar();
    this.#vpnExpired = false;
    this.#epoch++;
    await this.save();
  }
}
