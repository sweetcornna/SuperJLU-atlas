import type { LoginStep, SessionSite, SessionState, SiteSession, SuperJLU } from '../api.ts';
import { Credentials, normalizeUsername } from '../auth/credentials.ts';
import type { Credential, CredentialRecord } from '../auth/credentials.ts';
import { LoginFlow, prepareJwxt } from '../auth/flow.ts';
import { checkSiteReply, matchesSite, sessionSites, sessionSiteIds } from '../auth/sites.ts';
import { emptySession, Sessions } from '../auth/sessions.ts';
import type { SessionRecord } from '../auth/sessions.ts';
import type { HostBridge } from '../host.ts';
import { NetworkError, SessionExpiredError } from '../internal.ts';
import type { Persist, Route } from '../internal.ts';
import { openVpn } from '../vpn/session.ts';
import { NetworkClient } from './client.ts';
import type { CookieJar } from './cookies.ts';
import { Transport } from './transport.ts';

export { NetworkClient } from './client.ts';
export { Transport } from './transport.ts';
export { CookieJar } from './cookies.ts';

export interface NetworkChange {
  action: 'login' | 'logout' | 'forget' | 'route' | 'refresh' | 'session';
  session?: SessionRecord;
  credentials?: CredentialRecord | null;
  forgotten?: string;
  credentialRevision?: string;
}
export type NetworkCommit = (change: NetworkChange, valid: () => boolean, activate: () => void) => Promise<boolean>;

export interface NetworkOptions {
  now?: () => Date;
  simulatorBase?: string;
  onStep?: (route: Route, step: LoginStep) => void;
  commit?: NetworkCommit;
  credentialRevision?: (username: string) => string | undefined;
}

/** Shared integration point for the app and headless hosts. restore() only reads Persist. */
export function createNetwork(host: Pick<HostBridge, 'http' | 'info' | 'image'>, persist: Persist, options: NetworkOptions = {}) {
  const now = options.now ?? (() => new Date());
  const nowMs = () => now().getTime();
  const transport = new Transport(host, options);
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
      const next = { ...change.session ?? sessions.record,
        remembered: change.credentials === undefined ? previous.remembered : change.credentials };
      const write = (record: SessionRecord & { remembered: CredentialRecord | null }) => persist.set('session', record);
      await write(next);
      if (!valid()) {
        await write(previous);
        return false;
      }
      activate();
      return true;
    });
    queue = done.then(() => {}, () => {});
    return done;
  });
  const sessions = new Sessions(persist, nowMs, (session, valid, activate) => commit({ action: 'refresh', session }, valid, activate));
  const credentials = new Credentials(persist);
  const client = new NetworkClient(transport, sessions);
  const credentialRevision = options.credentialRevision ?? (() => undefined);
  let continuation: { jar: CookieJar; username: string; revision?: string; remember?: Credential } | undefined;
  let connecting: Promise<boolean> | undefined;
  let direct: LoginFlow;
  let webvpn: LoginFlow;

  function accept(route: Route, jar: CookieJar, username: string, ready: boolean, valid: () => boolean, revision?: string, remember?: Credential) {
    return mutate(async () => {
      if (!valid()) return false;
      const session = sessions.login(route, jar, username, ready);
      const updated = remember && credentials.next(remember);
      return commit({ action: 'login', session, credentials: updated, credentialRevision: revision }, valid, () => {
        sessions.install(session);
        if (updated !== undefined) credentials.install(updated);
        continuation = undefined;
        checkedAt = null;
      });
    });
  }
  const flow = (route: Route) => new LoginFlow({
    image: host.image, transport, sessions, credentials, route, now: nowMs,
    onStep: step => options.onStep?.(route, step),
    credentialRevision,
    accept: (jar, username, ready, valid, revision, remember) => accept(route, jar, username, ready, valid, revision, remember),
    retainCas: (jar, username, revision, remember) => { continuation = { jar, username, revision, remember }; },
  });
  direct = flow('direct');
  webvpn = flow('webvpn');

  async function check(): Promise<SessionState> {
    const epoch = sessions.epoch;
    const state = await client.check();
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
      const epoch = sessions.epoch;
      const jar = siteJar(site);
      if (!jar.serialize().cookies.length) return siteStatus(site);
      const url = sessionSites[site][1];
      const reply = await transport.request(jar, 'direct', 'GET', url, { raw: true, site, followRedirects: site !== 'cas' });
      const state = checkSiteReply(site, reply);
      const checked = { state, checkedAt: now().toISOString() };
      return mutate(async () => {
        const stale = () => new SessionExpiredError(site, '会话已切换，请重新检查');
        if (sessions.epoch !== epoch) throw stale();
        const record = sessions.record;
        const updated: SessionRecord = { ...record, siteChecks: { ...record.siteChecks, [site]: checked } };
        if (site === 'vpn' && record.vpn && (state === 'ok' || state === 'expired')) {
          updated.vpn = { ...record.vpn, state, cookies: jar.serialize().cookies.filter(cookie => matchesSite(cookie.domain, site)) };
        }
        if (!await commit({ action: 'refresh', session: updated }, () => sessions.epoch === epoch && sessions.record === record,
          () => sessions.install(updated, false))) throw stale();
        return siteStatus(site);
      });
    },
    clear(site) {
      auth.cancel();
      cancelVpn();
      return mutate(async () => {
        const previous = sessions.record;
        const record: SessionRecord = { ...previous, siteChecks: { ...previous.siteChecks } };
        delete record.siteChecks![site];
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
        await commit({ action: 'session', session: record }, () => sessions.record === previous, () => {
          sessions.install(record);
          if (site === 'jwxt') checkedAt = null;
        });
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
        await commit({ action: 'logout', session, credentials: updated, forgotten: updated !== undefined ? username : undefined }, () => true, () => {
          sessions.install(session);
          if (updated !== undefined) credentials.install(updated);
          checkedAt = null;
        });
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
        await commit({ action: 'forget', credentials: updated, forgotten: username }, () => true, () => credentials.install(updated));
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
        await commit({ action: 'route', session }, () => true, () => { sessions.install(session); checkedAt = null; });
      });
    },
    connectVpn,
  };
}
