import type { AppState, SuperJLU } from '../api.ts';
import type { HostBridge } from '../host.ts';
import { NetworkError, ParseError } from '../internal.ts';
import { anonymousGet, decodeBase64, redirects } from '../network/public-http.ts';

const repo = 'sweetcornna/SuperJLU-atlas';
const api = `https://api.github.com/repos/${repo}/releases/latest`;
const releases = `https://github.com/${repo}/releases/`;
const number = /^(0|[1-9]\d*)$/;
const semver = /^[vV]?(0|[1-9]\d*)(?:\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?)?(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/;

function parse(v: string) {
  const m = semver.exec(v.trim());
  if (!m) return null;
  const pre = m[4]?.split('.') ?? [];
  if (pre.some(x => /^\d+$/.test(x) && !number.test(x))) return null;
  return { core: [m[1]!, m[2] ?? '0', m[3] ?? '0'], pre };
}

const cmp = (a: string | number, b: typeof a) => a === b ? 0 : a < b ? -1 : 1;
const digits = (a: string, b: string) => cmp(a.length, b.length) || cmp(a, b);

/** SemVer 2.0 precedence; a leading release-tag v is accepted. */
export function compareVersions(candidate: string, current: string): number | null {
  const a = parse(candidate), b = parse(current);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) {
    const diff = digits(a.core[i]!, b.core[i]!);
    if (diff) return diff;
  }
  if (!a.pre.length || !b.pre.length) return cmp(Number(!a.pre.length), Number(!b.pre.length));
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i]!, y = b.pre[i]!;
    const nx = number.test(x), ny = number.test(y);
    const diff = nx && ny ? digits(x, y) : nx !== ny ? cmp(Number(ny), Number(nx)) : cmp(x, y);
    if (diff) return diff;
  }
  return cmp(a.pre.length, b.pre.length);
}

export function summarizeRelease(raw: unknown, current: string): AppState['update'] {
  if (!raw || typeof raw !== 'object') return null;
  const release = raw as { tag_name?: unknown; html_url?: unknown; body?: unknown; draft?: boolean; prerelease?: boolean };
  if (release.draft || release.prerelease || typeof release.tag_name !== 'string') return null;
  const tag = release.tag_name.trim();
  if (compareVersions(tag, current) !== 1) return null;
  const expected = releases + 'tag/' + encodeURIComponent(tag);
  const url = release.html_url === expected ? release.html_url : expected;
  return { latest: tag.replace(/^[vV]/, ''), url, notes: typeof release.body === 'string' ? release.body : '' };
}

export function createUpdateModule(ctx: { host: HostBridge; channel?: () => 'stable' | 'off' }): SuperJLU['update'] {
  return {
    async check() {
      if (ctx.channel?.() === 'off') return null;
      const info = await ctx.host.info();
      if (info.platform === 'ios') return null;
      if (!parse(info.appVersion)) throw new ParseError('update', '无法识别当前应用版本');
      const agent: [string, string] = ['User-Agent', `SuperJLU-Atlas/${info.appVersion}`];
      const r = await anonymousGet(ctx.host, api, [['Accept', 'application/vnd.github+json'], agent], 6000).catch(() => null);
      if (r?.status === 404) return null;
      if (r?.status !== 200) {
        const page = await anonymousGet(ctx.host, releases + 'latest', [['Accept', 'text/html'], agent], 6000);
        const location = page.headers.find(([key]) => key.toLowerCase() === 'location')?.[1];
        if (location && redirects.has(page.status)) {
          const target = new URL(location, releases);
          if (target.href === releases || target.href === releases.slice(0, -1)) return null;
          const tag = target.href.startsWith(releases + 'tag/') ? target.href.slice((releases + 'tag/').length) : '';
          if (parse(tag)) return summarizeRelease({ tag_name: tag }, info.appVersion);
        }
        throw new NetworkError('http', '暂时无法检查新版本', page.status);
      }
      const text = new TextDecoder().decode(decodeBase64(r.body));
      let release: { tag_name?: unknown } | null;
      try { release = JSON.parse(text); } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new ParseError('update', '更新服务返回的内容不是 JSON，请稍后再试。');
      }
      if (!release || typeof release.tag_name !== 'string' || !parse(release.tag_name)) {
        throw new ParseError('update', '无法识别发布版本');
      }
      return summarizeRelease(release, info.appVersion);
    },
  };
}
