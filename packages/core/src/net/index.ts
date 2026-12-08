import type { LoginStep, SessionState, SuperJLU } from '../api.ts';
import { Credentials, normalizeUsername } from '../auth/credentials.ts';
import type { Credential, CredentialRecord } from '../auth/credentials.ts';
import { LoginFlow, prepareJwxt } from '../auth/flow.ts';
import { emptySession, Sessions } from '../auth/sessions.ts';
import type { SessionRecord } from '../auth/sessions.ts';
import type { HostBridge } from '../host.ts';
import { SessionExpiredError } from '../internal.ts';
import type { Persist, Route } from '../internal.ts';
import { openVpn } from '../vpn/session.ts';
import { NetworkClient } from './client.ts';
import type { CookieJar } from './cookies.ts';
import { Transport } from './transport.ts';

export { NetworkClient } from './client.ts';
export { Transport } from './transport.ts';
export { CookieJar } from './cookies.ts';

export interface NetworkChange {
  action: 'login' | 'logout' | 'forget' | 'route' | 'refresh';
  session?: SessionRecord;
  credentials?: CredentialRecord | null;
  forgotten?: string;
}
export type NetworkCommit = (change: NetworkChange, valid: () => boolean, activate: () => void) => Promise<boolean>;

export interface NetworkOptions {
  now?: () => Date;
  simulatorBase?: string;
  onStep?: (route: Route, step: LoginStep) => void;
  commit?: NetworkCommit;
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
  let continuation: { jar: CookieJar; username: string; remember?: Credential } | undefined;
  let connecting: Promise<boolean> | undefined;
  let direct: LoginFlow;
  let webvpn: LoginFlow;

  function accept(route: Route, jar: CookieJar, username: string, ready: boolean, valid: () => boolean, remember?: Credential) {
    return mutate(async () => {
      if (!valid()) return false;
      const session = sessions.login(route, jar, username, ready);
      const updated = remember && credentials.next(remember);
      return commit({ action: 'login', session, credentials: updated }, valid, () => {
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
    accept: (jar, username, ready, valid, remember) => accept(route, jar, username, ready, valid, remember),
    retainCas: (jar, username, remember) => { continuation = { jar, username, remember }; },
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
    const valid = (): boolean => connecting === operation && continuation === pending && sessions.epoch === epoch;
    const operation: Promise<boolean> = (async () => {
      await openVpn(transport, jar);
      if (!valid()) return false;
      const ready = await prepareJwxt(transport, jar, 'webvpn');
      return valid() && await accept('webvpn', jar, username, ready, valid, pending?.remember);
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
          return { step: 'error', error: { code: 'need-vpn', message: error instanceof Error ? error.message : 'WebVPN 连接失败' } };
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
    client, auth, vpn,
    async restore(route?: Route, owner?: string | null) {
      const remembered = options.commit ? undefined :
        (await persist.get<SessionRecord & { remembered?: CredentialRecord | null }>('session'))?.remembered;
      await Promise.all([sessions.restore(route, owner), credentials.restore(remembered)]);
    },
    fence: () => sessions.install(sessions.record),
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
