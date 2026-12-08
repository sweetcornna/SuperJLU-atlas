import type { SessionSite, SessionState, SiteSession } from '../api.ts';
import type { Persist, Route } from '../internal.ts';
import { isVpnHost } from '../vpn/route.ts';
import type { Cookie } from '../net/cookies.ts';
import { CookieJar } from '../net/cookies.ts';
import { matchesSite } from './sites.ts';
import { CAS_LOGIN } from '../net/sites.ts';

type SavedJar = ReturnType<CookieJar['serialize']>;
type State = Exclude<SessionState, 'checking'>;
interface RouteRecord extends SavedJar { username?: string; state?: State; }
interface SplitRecord {
  version: 2;
  route: Route;
  direct?: RouteRecord;
  webvpn?: RouteRecord;
}

export interface SessionRecord {
  version: 3;
  owner: string | null;
  route: Route;
  direct?: RouteRecord;
  webvpn?: RouteRecord;
  cas?: RouteRecord;
  vpn?: RouteRecord;
  siteChecks?: Partial<Record<SessionSite, Pick<SiteSession, 'state' | 'checkedAt'>>>;
}

export type SessionReduction = (latest: SessionRecord) => SessionRecord;
export type SessionWrite = (reduce: SessionReduction, fence?: string, site?: SessionSite) => Promise<boolean>;
const isCas = (cookie: Cookie) => cookie.domain === 'cas.jlu.edu.cn';
const isVpn = (cookie: Cookie) => isVpnHost(cookie.domain);
const isBusiness = (cookie: Cookie) => !isCas(cookie) && !isVpn(cookie);
export const emptySession = (route: Route): SessionRecord => ({ version: 3, owner: null, route });

export class Sessions {
  #persist: Persist;
  #now: () => number;
  #write: SessionWrite;
  #record: SessionRecord = emptySession('direct');
  #jars: Record<Route, CookieJar>;
  #epoch = 0;
  readonly fence: (site?: SessionSite) => string | undefined;

  constructor(persist: Persist, now: () => number, write: SessionWrite, fence: (site?: SessionSite) => string | undefined = () => undefined) {
    this.#persist = persist;
    this.#now = now;
    this.#write = write;
    this.fence = fence;
    this.#jars = { direct: this.newJar(), webvpn: this.newJar() };
  }

  get record() { return this.#record; }
  get route(): Route { return this.#record.route; }
  get epoch(): number { return this.#epoch; }
  get username(): string | undefined { return this.#record.owner ?? undefined; }
  get state(): SessionState { return this.#record[this.route]?.state ?? 'none'; }
  get vpnState(): SessionState { return this.#record.vpn?.state ?? 'none'; }
  newJar(): CookieJar { return new CookieJar(this.#now); }
  jar(route: Route): CookieJar { return this.#jars[route]; }

  withCas(jar = this.newJar()): CookieJar {
    jar.import(this.#record.cas);
    return jar;
  }

  hasCas(jar: CookieJar): boolean { return jar.header(CAS_LOGIN) !== ''; }

  install(record: SessionRecord, advance = true): void {
    if (advance) this.#epoch++;
    const previous = this.#record;
    this.#record = record;
    for (const route of ['direct', 'webvpn'] as const) {
      if (!advance && previous[route] === record[route] && previous.cas === record.cas &&
          (route === 'direct' || previous.vpn === record.vpn)) continue;
      const jar = this.withCas();
      jar.import(record[route]);
      if (route === 'webvpn') jar.import(record.vpn);
      this.#jars[route] = jar;
    }
  }

  async restore(route?: Route, owner?: string | null, advance = true): Promise<void> {
    const saved = await this.#persist.get<SplitRecord | SessionRecord | RouteRecord>('session');
    const version = saved && 'version' in saved ? saved.version : 1;
    const selected = route ?? (saved && 'route' in saved ? saved.route : 'direct');
    if (saved && 'owner' in saved) {
      const valid = (owner === undefined || owner === saved.owner) &&
        [saved.direct, saved.webvpn, saved.cas, saved.vpn].every(part => !part || saved.owner !== null && part.username === saved.owner);
      const { owner: username, direct, webvpn, cas, vpn, siteChecks } = saved;
      this.install(valid ? { version: 3, owner: username, route: selected, direct, webvpn, cas, vpn, siteChecks } : emptySession(selected), advance);
      return;
    }
    const split = version === 2 ? saved as SplitRecord : undefined;
    const legacy = version === 1 ? saved as RouteRecord | null : null;
    const candidate = split?.[selected]?.username ?? split?.direct?.username ?? split?.webvpn?.username ?? legacy?.username;
    if (!candidate || owner !== undefined && owner !== candidate) {
      this.install(emptySession(selected), advance);
      return;
    }
    const own = (record: RouteRecord | null | undefined, predicate: (cookie: Cookie) => boolean, state: State) => {
      if (!record || record.username !== candidate) return undefined;
      const jar = this.newJar();
      jar.import(record);
      const cookies = jar.serialize().cookies.filter(predicate);
      return cookies.length || state === 'expired' ? { cookies, username: candidate, state } : undefined;
    };
    // The earlier split writes have no shared revision. Only cookies carrying the
    // selected owner, or embedded in its original single record, can be recovered.
    const [oldCas, oldVpn] = await Promise.all([
      this.#persist.get<RouteRecord>('session-cas'), this.#persist.get<RouteRecord>('session-vpn'),
    ]);
    this.install({
      version: 3, owner: candidate, route: selected,
      direct: own(split?.direct ?? (selected === 'direct' ? legacy : null), isBusiness, split?.direct?.state ?? 'ok'),
      webvpn: own(split?.webvpn ?? (selected === 'webvpn' ? legacy : null), isBusiness, split?.webvpn?.state ?? 'ok'),
      cas: own(oldCas, isCas, 'ok') ?? own(legacy, isCas, 'ok'),
      vpn: own(oldVpn, isVpn, oldVpn?.state ?? 'ok') ?? own(legacy, isVpn, 'ok'),
    }, advance);
  }

  login(route: Route, jar: CookieJar, owner: string, ready: boolean, latest = this.#record): SessionRecord {
    const previous = latest.owner === owner ? latest : emptySession(route);
    const cookies = jar.serialize().cookies;
    const part = (filter: (cookie: Cookie) => boolean, state: State): RouteRecord => ({
      username: owner, cookies: cookies.filter(filter), state,
    });
    const cas = part(isCas, 'ok'), vpn = part(isVpn, 'ok');
    const siteChecks = { ...previous.siteChecks };
    if (cas.cookies.length) delete siteChecks.cas;
    if (route === 'webvpn') delete siteChecks.vpn;
    return { ...previous, owner, route, siteChecks, [route]: part(isBusiness, ready ? 'ok' : 'none'),
      cas: cas.cookies.length ? cas : previous.cas, vpn: route === 'webvpn' ? vpn : previous.vpn };
  }

  async markExpired(route: Route, fence?: string): Promise<void> {
    await this.#write(latest => {
      const part = latest[route];
      return part && part.state !== 'expired' ? { ...latest, [route]: { ...part, state: 'expired' } } : latest;
    }, fence, 'jwxt');
  }

  async markVpnExpired(fence?: string): Promise<void> {
    await this.#write(latest => {
      const { owner, vpn } = latest;
      return owner && vpn?.state !== 'expired' ? { ...latest, vpn: { cookies: vpn?.cookies ?? [], username: owner, state: 'expired' } } : latest;
    }, fence, 'vpn');
  }

  async refreshed(route: Route, jar: CookieJar, fence?: string): Promise<boolean> {
    if (!this.username) return true;
    return this.#write(latest => {
      const renewed = this.login(route, jar, latest.owner!, true, latest);
      const part = renewed[route]!;
      part.cookies = [...latest[route]?.cookies.filter(cookie => !matchesSite(cookie.domain, 'jwxt')) ?? [],
        ...part.cookies.filter(cookie => matchesSite(cookie.domain, 'jwxt'))];
      return { ...latest, cas: renewed.cas, [route]: part };
    }, fence, 'jwxt');
  }
}
