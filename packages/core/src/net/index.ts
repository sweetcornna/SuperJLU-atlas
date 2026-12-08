import type { LoginStep, SessionState, SuperJLU } from '../api.ts';
import { Credentials } from '../auth/credentials.ts';
import { LoginFlow, prepareJwxt } from '../auth/flow.ts';
import { Sessions } from '../auth/sessions.ts';
import type { HostBridge } from '../host.ts';
import { SessionExpiredError } from '../internal.ts';
import type { Persist, Route } from '../internal.ts';
import { openVpn } from '../vpn/session.ts';
import { NetworkClient } from './client.ts';
import { Transport } from './transport.ts';

export { NetworkClient } from './client.ts';
export { Transport } from './transport.ts';
export { CookieJar } from './cookies.ts';

export interface NetworkOptions {
  now?: () => Date;
  simulatorBase?: string;
  onStep?: (route: Route, step: LoginStep) => void;
}

/** Shared integration point for the app and headless hosts. restore() only reads Persist. */
export function createNetwork(host: Pick<HostBridge, 'http' | 'info' | 'image'>, persist: Persist, options: NetworkOptions = {}) {
  const now = options.now ?? (() => new Date());
  const nowMs = () => now().getTime();
  const transport = new Transport(host, options);
  const sessions = new Sessions(persist, nowMs);
  const credentials = new Credentials(persist);
  const client = new NetworkClient(transport, sessions);
  const flow = (route: Route) => new LoginFlow({
    image: host.image, transport, sessions, credentials, route, now: nowMs,
    onStep: step => options.onStep?.(route, step),
  });
  const direct = flow('direct');
  const webvpn = flow('webvpn');
  let connecting: Promise<void> | undefined;
  let checkedAt: string | null = null;

  async function check(): Promise<SessionState> {
    const state = await client.check();
    checkedAt = now().toISOString();
    return state;
  }

  const auth: SuperJLU['auth'] = {
    start(username, password, remember) {
      webvpn.cancel();
      return direct.start(username, password, remember);
    },
    sendCode: () => direct.sendCode(),
    verify: code => direct.verify(code),
    cancel: () => direct.cancel(),
    async logout(opts) {
      direct.cancel();
      webvpn.cancel();
      const username = sessions.username ?? sessions.casUsername ?? credentials.usernames()[0];
      await sessions.clear();
      if (opts?.forgetPassword && username) await credentials.forget(username);
      checkedAt = null;
    },
    forgetAccount: username => credentials.forget(username),
    check,
  };
  const vpn: SuperJLU['vpn'] = {
    start(username, password, remember) {
      direct.cancel();
      return webvpn.start(username, password, remember);
    },
    sendCode: () => webvpn.sendCode(),
    verify: code => webvpn.verify(code),
    cancel: () => webvpn.cancel(),
  };

  return {
    client, auth, vpn,
    async restore(route?: Route) {
      await Promise.all([sessions.restore(route), credentials.restore()]);
    },
    session: () => ({ jwxt: sessions.state, vpn: sessions.vpnState, checkedAt }),
    username: () => sessions.username,
    savedAccounts: () => credentials.usernames(),
    keepalive: check,
    setRoute: (route: Route) => sessions.setRoute(route),
    connectVpn(): Promise<void> {
      if (connecting) return connecting;
      const epoch = sessions.epoch;
      const jar = sessions.withCas();
      const username = sessions.casUsername;
      if (!sessions.hasCas(jar)) {
        return Promise.reject(new SessionExpiredError('cas', '统一认证会话不可用，请在「更多 → 登录」选择「校外 WebVPN」后登录。'));
      }
      connecting = (async () => {
        await openVpn(transport, jar);
        const ready = await prepareJwxt(transport, jar, 'webvpn');
        if (sessions.epoch !== epoch) return;
        await sessions.acceptLogin('webvpn', jar, username, ready);
      })().finally(() => { connecting = undefined; });
      return connecting;
    },
  };
}
