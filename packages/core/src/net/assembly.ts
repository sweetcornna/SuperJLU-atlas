import type { LoginStep, SessionSite, SessionState, SiteSession, SuperJLU } from '../api.ts';
import { Credentials, normalizeUsername } from '../auth/credentials.ts';
import type { Credential, CredentialRecord } from '../auth/credentials.ts';
import type { LoginFlow } from '../auth/flow.ts';
import { checkSiteReply, matchesSite, sessionSites, sessionSiteIds } from '../auth/sites.ts';
import { emptySession, Sessions } from '../auth/sessions.ts';
import type { SessionRecord, SessionReduction } from '../auth/sessions.ts';
import type { HostBridge } from '../host.ts';
import { NetworkError, SessionExpiredError } from '../internal.ts';
import type { Persist, Route, SchoolClient } from '../internal.ts';
import { routeUrl } from '../vpn/route.ts';
import type { NetworkClient } from './client.ts';
import type { CookieJar } from './cookies.ts';
import type { Transport } from './transport.ts';

export function clearSessionSite(previous: SessionRecord, site: SessionSite): SessionRecord {
  const record = { ...previous, siteChecks: { ...previous.siteChecks } };
  delete record.siteChecks[site];
  if (site === 'cas' || site === 'vpn') delete record[site];
  if (site === 'vpn') delete record.webvpn;
  for (const route of ['direct', 'webvpn'] as const) {
    const part = record[route];
    if (!part) continue;
    const cookies = part.cookies.filter(cookie => !matchesSite(cookie.domain, site));
    if (site === 'jwxt' || cookies.length !== part.cookies.length) record[route] = {
      ...part, cookies, state: site === 'jwxt' ? 'none' : part.state,
    };
  }
  return record;
}

export interface NetworkChange {
  action: 'login' | 'logout' | 'forget' | 'route' | 'refresh' | 'session';
  session?: SessionRecord;
  credentials?: CredentialRecord | null;
  forgotten?: string;
  remember?: Credential;
  reduceSession?: SessionReduction;
  credentialRevision?: string;
  fence?: string;
  site?: SessionSite;
}
export type NetworkCommit = (change: NetworkChange, valid: () => boolean, activate: () => void) => Promise<boolean>;

export interface NetworkOptions {
  now?: () => Date;
  simulatorBase?: string;
  onStep?: (route: Route, step: LoginStep) => void;
  commit?: NetworkCommit;
  credentialRevision?: (username: string) => string | undefined;
  sessionFence?: (site?: SessionSite) => string;
}

/** Shared integration point for the app and headless hosts. restore() only reads Persist. */
export function createNetwork(host: Pick<HostBridge, 'http' | 'info' | 'image'>, persist: Persist, options: NetworkOptions = {}) {
  const now = options.now ?? (() => new Date());
  const nowMs = () => now().getTime();
  let connection: { transport: Transport; client: NetworkClient } | undefined;
  let loading: Promise<NonNullable<typeof connection>> | undefined;
  const loadConnection = () => loading ??= Promise.all([import('./transport.ts'), import('./client.ts')]).then(([http, network]) => {
    const transport = new http.Transport(host, options);
    return connection = { transport, client: new network.NetworkClient(transport, sessions) };
  });
  const transport: Pick<Transport, 'request'> = {
    async request(...args) { return (await loadConnection()).transport.request(...args); },
  };
  let queue = Promise.resolve();
  let checkedAt: string | null = null;
  let mutations = Promise.resolve();
  function mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = mutations.then(operation);
    mutations = result.then(() => {}, () => {});
    return result;
  }
  const commit: NetworkCommit = options.commit ?? ((change, valid, activate) => {
    const done = queue.then(async () => {
      if (!valid()) return false;
      const previous = { ...sessions.record, remembered: credentials.next() };
      const session = change.reduceSession?.(sessions.record) ?? change.session ?? sessions.record;
      const next = { ...session, remembered: change.credentials === undefined ? previous.remembered : change.credentials };
      const write = (record: SessionRecord & { remembered: CredentialRecord | null }) => persist.set('session', record);
      await write(next);
      if (!valid()) {
        await write(previous);
        return false;
      }
      activate();
      if (change.reduceSession) sessions.install(session, false);
      return true;
    });
    queue = done.then(() => {}, () => {});
    return done;
  });
  const sessions = new Sessions(persist, nowMs, (reduceSession, fence, site) =>
    commit({ action: 'refresh', reduceSession, fence, site }, () => true, () => {}), options.sessionFence);
  const credentials = new Credentials(persist);
  async function currentClient() {
    const epoch = sessions.epoch;
    const { client } = await loadConnection();
    if (epoch !== sessions.epoch) throw new SessionExpiredError('jwxt', '账号或连接方式已切换');
    return client;
  }
  const client: SchoolClient = {
    get route() { return sessions.route; },
    rewrite: url => routeUrl(url, sessions.route).href,
    stats: () => connection?.client.stats() ?? { requests: 0, totalMs: 0 },
    async request(...args) { return (await currentClient()).request(...args); },
    async emap<T>(...args: Parameters<SchoolClient['emap']>) { return (await currentClient()).emap<T>(...args); },
  };
  const credentialRevision = options.credentialRevision ?? (() => undefined);
  let continuation: { jar: CookieJar; username: string; revision?: string; remember?: Credential } | undefined;
  let connecting: Promise<boolean> | undefined;

  function accept(route: Route, jar: CookieJar, username: string, ready: boolean, valid: () => boolean, revision?: string, remember?: Credential) {
    return mutate(async () => {
      if (!valid()) return false;
      const session = sessions.login(route, jar, username, ready);
      const updated = remember && credentials.next(remember);
      return commit({ action: 'login', session, remember, credentials: updated, credentialRevision: revision,
        reduceSession: latest => sessions.login(route, jar, username, ready, latest) }, valid, () => {
        sessions.install(session);
        if (updated !== undefined) credentials.install(updated);
        continuation = undefined;
        checkedAt = null;
      });
    });
  }
  function flow(route: Route) {
    let instance: LoginFlow | undefined;
    let pending: Promise<LoginFlow> | undefined;
    let queued: { username: string } | undefined;
    const load = () => pending ??= import('../auth/flow.ts').then(({ LoginFlow }) => instance = new LoginFlow({
      image: host.image, transport, sessions, credentials, route, now: nowMs, credentialRevision,
      onStep: step => options.onStep?.(route, step),
      accept: (jar, username, ready, valid, revision, remember) => accept(route, jar, username, ready, valid, revision, remember),
      retainCas: (jar, username, revision, remember) => { continuation = { jar, username, revision, remember }; },
    }));
    return {
      async start(...args: Parameters<LoginFlow['start']>) {
        if (instance) return instance.start(...args);
        const start = queued = { username: normalizeUsername(args[0]) };
        const epoch = sessions.epoch, revision = credentialRevision(start.username);
        const ready = await load();
        if (queued !== start || sessions.epoch !== epoch || credentialRevision(start.username) !== revision) return { step: 'idle' } as const;
        queued = undefined;
        return ready.start(...args);
      },
      cancel(username?: string) {
        if (username === undefined || queued?.username === username) queued = undefined;
        if (instance) instance.cancel(username);
        else if (username === undefined) options.onStep?.(route, { step: 'idle' });
      },
      captcha(terminal?: boolean) { return instance ? instance.captcha(terminal) : load().then(flow => flow.captcha(terminal)); },
      sendCode(captcha?: string) { return instance ? instance.sendCode(captcha) : load().then(flow => flow.sendCode(captcha)); },
      verify(code: string) { return instance ? instance.verify(code) : load().then(flow => flow.verify(code)); },
    };
  }
  const direct = flow('direct'), webvpn = flow('webvpn');

  async function check(): Promise<SessionState> {
    const epoch = sessions.epoch;
    const state = await (await currentClient()).check();
    if (epoch !== sessions.epoch) throw new SessionExpiredError('jwxt', '账号或连接方式已切换');
    checkedAt = now().toISOString();
    return state;
  }

  function siteJar(site: SessionSite) {
    const record = sessions.record;
    const jar = sessions.newJar();
    if (site === 'vpn' || site === 'cas') jar.import(record[site]);
    else jar.import({ cookies: sessions.jar(record.route).serialize().cookies.filter(cookie => matchesSite(cookie.domain, site)) });
    return jar;
  }

  function siteStatus(site: SessionSite): SiteSession {
    const { record } = sessions;
    const checked = record.siteChecks?.[site];
    const saved = site === 'jwxt' ? sessions.state : site === 'vpn' ? sessions.vpnState :
      siteJar(site).serialize().cookies.length ? 'ok' : 'none';
    const state = site === 'jwxt' ? saved : saved === 'expired' || checked?.state === 'expired' ? 'expired' :
      saved === 'none' ? 'none' : checked?.state ?? saved;
    return { id: site, name: sessionSites[site][0], state, checkedAt: site === 'jwxt' ? checkedAt : checked?.checkedAt ?? null };
  }

  const sessionAccess: NonNullable<SuperJLU['sessions']> = {
    list: () => sessionSiteIds.map(siteStatus),
    async check(site) {
      if (site === 'jwxt') {
        await check();
        return siteStatus(site);
      }
      const epoch = sessions.epoch, fence = sessions.fence(site);
      const jar = siteJar(site);
      if (!jar.serialize().cookies.length) return siteStatus(site);
      const url = sessionSites[site][1];
      const reply = await transport.request(jar, 'direct', 'GET', url, { raw: true, site, followRedirects: site !== 'cas' });
      const state = await checkSiteReply(site, reply);
      const checked = { state, checkedAt: now().toISOString() };
      return mutate(async () => {
        const stale = () => new SessionExpiredError(site, '会话已切换，请重新检查');
        if (sessions.epoch !== epoch) throw stale();
        const cookies = jar.serialize().cookies.filter(cookie => matchesSite(cookie.domain, site));
        const reduceSession: SessionReduction = latest => ({
          ...latest, siteChecks: { ...latest.siteChecks, [site]: checked },
          ...(site === 'vpn' && latest.vpn && (state === 'ok' || state === 'expired')
            ? { vpn: { ...latest.vpn, state, cookies } } : {}),
        });
        if (!await commit({ action: 'refresh', reduceSession, fence, site }, () => sessions.epoch === epoch,
          () => {})) throw stale();
        return siteStatus(site);
      });
    },
    clear(site) {
      auth.cancel();
      cancelVpn();
      return mutate(async () => {
        const previous = sessions.record;
        const record = clearSessionSite(previous, site);
        if (!await commit({ action: 'session', session: record, site }, () => sessions.record === previous, () => {
          sessions.install(record);
          if (site === 'jwxt') checkedAt = null;
        })) throw new SessionExpiredError(site, '会话已切换，请重新清理');
      });
    },
  };

  function connectVpn(): Promise<boolean> {
    if (connecting) return connecting;
    const pending = continuation;
    const epoch = sessions.epoch;
    const jar = sessions.newJar();
    jar.import(pending?.jar.serialize() ?? sessions.withCas().serialize());
    const username = pending?.username ?? sessions.username;
    if (!username || !sessions.hasCas(jar)) {
      return Promise.reject(new SessionExpiredError('cas', '统一认证会话不可用，请在「更多 → 登录」选择「校外 WebVPN」后登录。'));
    }
    const revision = pending ? pending.revision : credentialRevision(username);
    const valid = (): boolean => connecting === operation && continuation === pending && sessions.epoch === epoch;
    const operation: Promise<boolean> = (async () => {
      const [{ openVpn }, { prepareJwxt }] = await Promise.all([import('../vpn/session.ts'), import('../auth/flow.ts')]);
      if (!valid()) return false;
      await openVpn(transport, jar);
      if (!valid()) return false;
      const ready = await prepareJwxt(transport, jar, 'webvpn');
      if (!valid()) return false;
      const accepted = await accept('webvpn', jar, username, ready, valid, revision, pending?.remember);
      if (!accepted && continuation === pending) continuation = undefined;
      return accepted;
    })().finally(() => { if (connecting === operation) connecting = undefined; });
    connecting = operation;
    return operation;
  }

  function cancelVpn() {
    webvpn.cancel();
    connecting = undefined;
    continuation = undefined;
  }
  const auth: SuperJLU['auth'] = {
    start(username, password, remember) {
      cancelVpn();
      return direct.start(username, password, remember);
    },
    captcha: terminal => direct.captcha(terminal),
    sendCode: captcha => direct.sendCode(captcha),
    verify: code => direct.verify(code),
    cancel() { direct.cancel(); continuation = undefined; },
    async logout(opts) {
      auth.cancel();
      cancelVpn();
      await mutate(async () => {
        const username = sessions.username ?? credentials.usernames()[0];
        const session = emptySession(sessions.route);
        const updated = opts?.forgetPassword && username ? credentials.next(undefined, username) : undefined;
        if (!await commit({ action: 'logout', session, credentials: updated, forgotten: updated !== undefined ? username : undefined }, () => true, () => {
          sessions.install(session);
          if (updated !== undefined) credentials.install(updated);
          checkedAt = null;
        })) throw new SessionExpiredError('jwxt', '会话已切换，请重新退出登录');
      });
    },
    async forgetAccount(username) {
      username = normalizeUsername(username);
      direct.cancel(username);
      webvpn.cancel(username);
      if (continuation?.username === username || sessions.username === username) {
        continuation = undefined;
        connecting = undefined;
      }
      await mutate(async () => {
        const updated = credentials.next(undefined, username);
        if (!await commit({ action: 'forget', credentials: updated, forgotten: username }, () => true, () => credentials.install(updated))) {
          throw new SessionExpiredError('jwxt', '档案已重置，请重新清除密码');
        }
      });
    },
    check,
  };
  const vpn: SuperJLU['vpn'] = {
    async start(username, password, remember) {
      direct.cancel();
      const pending = continuation;
      if (pending && pending.username === normalizeUsername(username)) {
        try {
          if (!await connectVpn()) return { step: 'idle' };
          const result = { step: 'success', username: pending.username } as const;
          if (sessions.username === pending.username && sessions.route === 'webvpn') options.onStep?.('webvpn', result);
          return result;
        } catch (error) {
          return { step: 'error', error: { code: error instanceof NetworkError ? 'school-down' : 'need-vpn', message: error instanceof Error ? error.message : 'WebVPN 连接失败' } };
        }
      }
      cancelVpn();
      return webvpn.start(username, password, remember);
    },
    captcha: terminal => webvpn.captcha(terminal),
    sendCode: captcha => webvpn.sendCode(captcha),
    verify: code => webvpn.verify(code),
    cancel: cancelVpn,
  };

  return {
    client, auth, vpn, sessions: sessionAccess,
    async restore(route?: Route, owner?: string | null, advance = true) {
      const remembered = options.commit ? undefined :
        (await persist.get<SessionRecord & { remembered?: CredentialRecord | null }>('session'))?.remembered;
      await Promise.all([sessions.restore(route, owner, advance), credentials.restore(remembered)]);
    },
    fence: () => sessions.install(sessions.record),
    installCredentials: (record: CredentialRecord | null) => credentials.install(record),
    installSession: (record: SessionRecord) => sessions.install(record, false),
    records: () => ({ session: sessions.record, credentials: credentials.next() }),
    session: () => ({ jwxt: sessions.state, vpn: sessions.vpnState, checkedAt }),
    username: () => sessions.username,
    savedAccounts: () => credentials.usernames(),
    keepalive: check,
    async setRoute(route: Route) {
      auth.cancel();
      cancelVpn();
      await mutate(async () => {
        const session = { ...sessions.record, route };
        if (!await commit({ action: 'route', session }, () => true, () => { sessions.install(session); checkedAt = null; })) {
          throw new SessionExpiredError('jwxt', '账号已切换，请重新设置连接方式');
        }
      });
    },
    connectVpn,
  };
}
