import type { SuperJLU } from '../api.ts';
import type { HostBridge } from '../host.ts';
import type { Clock, Route } from '../internal.ts';
import { anonymousGet } from './public-http.ts';

const targets = [
  ['统一认证', 'https://cas.jlu.edu.cn/tpass/login'],
  ['教务系统', 'https://iedu.jlu.edu.cn/'],
  ['学校 OA（直连检测）', 'https://oa.jlu.edu.cn/defaultroot/'],
  ['WebVPN 门户', 'https://vpn.jlu.edu.cn/'],
] as const;

export const campusReachable = (items: { name: string; ok: boolean }[]) =>
  items.some(item => item.ok && (item.name === targets[1][0] || item.name === targets[2][0]));

interface Context {
  host: HostBridge; clock: Clock;
  setRoute: (r: Route) => Promise<void>;
  simulatorBase?: string;
}

const schoolHttps = (url: URL) => url.protocol === 'https:' && /(?:^|\.)jlu\.edu\.cn$/.test(url.hostname);

export function createNetworkModule({ host, setRoute, simulatorBase }: Context): SuperJLU['network'] {
  return {
    async check() {
      const items = await Promise.all(targets.map(async ([name, url]) => {
        const started = performance.now();
        try {
          const r = await anonymousGet(host, url, [], 6000, schoolHttps, simulatorBase);
          return { name, ok: r.status >= 200 && r.status < 400, ms: Math.round(performance.now() - started), detail: `HTTP ${r.status}` };
        } catch (cause) {
          const code = (cause as { code?: string } | null)?.code;
          const detail = code === 'timeout' ? '连接超时' : code === 'tls' ? 'HTTPS 连接失败' : '暂时无法连接';
          return { name, ok: false, ms: Math.round(performance.now() - started), detail };
        }
      }));
      if (items[0]?.ok && items[3]?.ok) for (const i of [items[1], items[2]]) {
        if (i && !i.ok) i.detail += '，校外可选择 WebVPN';
      }
      return { items };
    },
    setRoute,
  };
}
