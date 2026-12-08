import { NetworkError, SessionExpiredError } from '../internal.ts';
import type { Response } from '../internal.ts';
import type { CookieJar } from '../net/cookies.ts';
import { CAS_LOGIN, looksLikeLogin, looksLikeVpnLogin } from '../net/sites.ts';
import type { Transport } from '../net/transport.ts';
import { isVpnHost, VPN_ORIGIN, VPN_SERVICE } from './route.ts';

export async function confirmVpn(transport: Pick<Transport, 'request'>, jar: CookieJar, landing?: Response): Promise<void> {
  const reply = landing?.url === VPN_ORIGIN + '/' ? landing :
    await transport.request(jar, 'direct', 'GET', VPN_ORIGIN + '/', { raw: true });
  if (reply.status >= 400) throw new NetworkError('http', `学校 WebVPN 请求失败（HTTP ${reply.status}）`, reply.status);
  const final = new URL(reply.url);
  const text = reply.text();
  if (await looksLikeLogin(final, text) || looksLikeVpnLogin(final, text)) {
    throw new SessionExpiredError('vpn', '学校 WebVPN 尚未确认登录，暂未切换同步通道。');
  }
  if (reply.status !== 200 || !isVpnHost(final.hostname)) {
    throw new NetworkError('http', '学校 WebVPN 尚未确认登录，暂未切换同步通道。', reply.status);
  }
}

export async function openVpn(transport: Pick<Transport, 'request'>, jar: CookieJar): Promise<void> {
  const url = CAS_LOGIN + '?service=' + encodeURIComponent(VPN_SERVICE);
  const reply = await transport.request(jar, 'direct', 'GET', url, { raw: true });
  if (!isVpnHost(new URL(reply.url).hostname)) {
    throw new SessionExpiredError('vpn', '未能建立应用内 WebVPN 会话，请重新登录统一身份认证后重试。');
  }
  await confirmVpn(transport, jar, reply);
}
