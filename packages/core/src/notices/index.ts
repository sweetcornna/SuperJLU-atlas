import type { NoticeDetail, NoticeItem, NoticeSource, Subscription, SuperJLU } from '../api.ts';
import type { HostBridge } from '../host.ts';
import { NetworkError, ParseError } from '../internal.ts';
import type { Clock, Persist, Response, SchoolClient } from '../internal.ts';
import { anonymousGet, decodeBase64, encodeBase64 } from '../network/public-http.ts';
import { cleanHtml, httpUrl, imageLinks, legacyAttachment, mergeAttachments } from './article.ts';
import type { Article, Attachment } from './article.ts';
import { collegeChannels, parseCollegeDetail, parseCollegeList } from './college.ts';
import { cachedOaTime, OA_BASE, OA_CHANNEL, parseOaDetail, parseOaList, safeOaUrl, shanghaiTime } from './oa.ts';

interface Context {
  client: SchoolClient; persist: Persist; clock: Clock; host: HostBridge;
  /** The integrating core supplies the current preference on each refresh. */
  noticeChannels?: () => NoticeSource[];
  simulatorBase?: string;
}

interface Cache {
  items: NoticeItem[];
  subscriptions: Subscription[];
  details: Record<string, Article>;
  pins_verified: Record<string, boolean>;
  oaChannelById: Record<string, string>;
  nextSubscription: number;
}

interface LegacyRow {
  id: string; title?: string; dept?: string; time?: string; url?: string; top?: boolean;
  text?: string; html?: string; attachments?: Attachment[];
}

interface LegacyOa {
  channels_items?: Record<string, LegacyRow[]>;
  pins_verified?: Record<string, boolean>;
  channels_updated?: Record<string, string>;
  updated?: string;
}

const cacheKey = 'notices';
const referer = { Referer: OA_BASE };
const accept: [string, string][] = [['Accept', 'text/html,image/*,*/*'], ['Accept-Language', 'zh-CN,zh;q=0.9']];
const descending = (a: string, b: string) => a === b ? 0 : a > b ? -1 : 1;

function noticeOrder(a: NoticeItem, b: NoticeItem) {
  const byDate = Number(b.pinned) - Number(a.pinned) || descending(a.publishedAt ?? '', b.publishedAt ?? '');
  if (byDate) return byDate;
  if (/^\d+$/.test(a.id) && /^\d+$/.test(b.id)) {
    const aa = a.id.replace(/^0+/, ''), bb = b.id.replace(/^0+/, '');
    return bb.length - aa.length || descending(aa, bb) || descending(a.id, b.id);
  }
  return descending(a.id, b.id);
}

function pageText(bytes: Uint8Array, type = ''): string {
  const utf8 = new TextDecoder().decode(bytes);
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type + ';' + utf8.slice(0, 2048))?.[1] ?? '';
  return /^(gb18030|gbk|gb2312)$/i.test(charset) || !charset && utf8.includes('\ufffd')
    ? new TextDecoder('gb18030').decode(bytes) : utf8;
}

function requireOk(status: number) {
  if (status < 200 || status >= 300) throw new NetworkError('http', '通知请求失败', status);
}

function imageMime(b: Uint8Array): string {
  if (b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71 && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10) return 'image/png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  const prefix = String.fromCharCode(...b.subarray(0, 12));
  if (prefix.startsWith('GIF87a') || prefix.startsWith('GIF89a')) return 'image/gif';
  if (prefix.startsWith('BM')) return 'image/bmp';
  if (prefix.startsWith('RIFF') && prefix.slice(8) === 'WEBP') return 'image/webp';
  throw new ParseError('notice.image', '返回的内容不是支持的图片');
}

export function createNoticesModule(ctx: Context) {
  let cache: Cache = { items: [], subscriptions: [], details: Object.create(null), pins_verified: {}, oaChannelById: {}, nextSubscription: 1 };
  let load: Promise<void> | undefined;
  let lastSave = Promise.resolve();
  let page = 0;
  let hasMore = true;
  let refreshTask: { more: boolean; result: Promise<void> } | undefined;
  const pendingDetails = new Map<string, Promise<Article>>();

  function init(): Promise<void> {
    return load ??= ctx.persist.get<Cache>(cacheKey).then(saved => {
      if (saved) cache = { ...saved, oaChannelById: saved.oaChannelById ?? {}, details: Object.assign(Object.create(null), saved.details),
        items: saved.items.map(item => item.source === 'oa' && !saved.pins_verified[saved.oaChannelById?.[item.id] ?? OA_CHANNEL]
          ? { ...item, pinned: false } : item) };
    });
  }

  function save() {
    const snapshot = cache;
    lastSave = lastSave.then(
      () => ctx.persist.set(cacheKey, snapshot),
      () => ctx.persist.set(cacheKey, snapshot),
    );
    return lastSave;
  }

  async function oaGet(url: string): Promise<Response> {
    const response = await ctx.client.request('GET', url, { site: 'oa', headers: referer });
    requireOk(response.status);
    return response;
  }

  async function readCollege(url: string, timeout: number) {
    const origin = new URL(url).hostname;
    const r = await anonymousGet(ctx.host, url, accept, timeout, u => u.protocol === 'https:' && u.hostname === origin, ctx.simulatorBase);
    requireOk(r.status);
    return r;
  }

  function matched(item: NoticeItem): string[] {
    const content = item.title + '\n' + item.dept;
    return cache.subscriptions.filter(s => (s.sources === 'all' || s.sources.includes(item.source))
      && content.includes(s.keyword)).map(s => s.id);
  }

  async function refreshOa(more: boolean) {
    if (more && !hasMore) return;
    const start = more ? page + 1 : 1;
    const items = new Map<string, NoticeItem>();
    const channelIds: Record<string, string> = {};
    let cursor = start - 1;
    let next = true;
    let verified = false;
    // v1 refreshes up to five pages so pinned results cannot crowd out the entire refresh.
    for (let n = start; n < start + 5 && next; n++) {
      const url = OA_BASE + `PortalInformation!jldxList.action?channelId=${OA_CHANNEL}&startPage=${n}`;
      const r = await oaGet(url);
      const data = parseOaList(pageText(r.bytes(), r.headers.get('content-type')?.[0]), ctx.clock.now());
      const before = items.size;
      for (const row of data.items) {
        if (!row.id || !row.url || items.has(row.id)) continue;
        const { id, title, dept, publishedAt, pinned, url: detailUrl } = row;
        // The detail link can contain a sub-channel. Pin confirmation belongs to the fetched list.
        channelIds[id] = OA_CHANNEL;
        items.set(id, { id, title, dept, publishedAt, source: 'oa', url: detailUrl,
          pinned: n === 1 && pinned, read: false, matched: [] });
      }
      if (n === 1) verified = items.size > 0;
      cursor = n;
      next = items.size > before && (data.totalPages === null || n < data.totalPages);
    }
    cache = { ...cache, oaChannelById: { ...cache.oaChannelById, ...channelIds },
      pins_verified: verified ? { ...cache.pins_verified, [OA_CHANNEL]: true } : cache.pins_verified };
    merge('oa', [...items.values()], verified);
    page = cursor;
    hasMore = next;
  }

  function merge(source: NoticeSource, added: NoticeItem[], verified = false) {
    const old = new Map(cache.items.map(i => [i.id, i]));
    if (verified) for (const [id, item] of old) {
      if (item.source === 'oa' && item.pinned && (cache.oaChannelById[id] ?? OA_CHANNEL) === OA_CHANNEL) old.set(id, { ...item, pinned: false });
    }
    for (const item of added) {
      const previous = old.get(item.id);
      old.set(item.id, { ...item, read: previous?.read ?? false, pinned: item.pinned || (!verified && !!previous?.pinned) });
    }
    const items = [...old.values()].map(i => i.source === source ? { ...i, matched: matched(i) } : i);
    cache = { ...cache, items: items.sort(noticeOrder) };
  }

  async function refreshAll(more: boolean) {
    await init();
    const sources = [...new Set(ctx.noticeChannels?.() ?? ['oa' as const])];
    const result = await Promise.allSettled(sources.map(async source => {
      if (source === 'oa') return refreshOa(more);
      const c = collegeChannels.get(source);
      if (!c || c.parser === 'link' || more) return;
      const r = await readCollege(c.url, 10_000);
      const type = r.headers.find(([k]) => k === 'content-type')?.[1];
      merge(source, parseCollegeList(pageText(decodeBase64(r.body), type), source));
    }));
    await save();
    const error = result.find(r => r.status === 'rejected');
    if (error?.status === 'rejected') throw error.reason;
  }

  function refresh({ more = false } = {}) {
    if (refreshTask?.more === more) return refreshTask.result;
    const previous = refreshTask?.result;
    const result = (previous ? previous.then(() => refreshAll(more), () => refreshAll(more)) : refreshAll(more))
      .finally(() => { if (refreshTask?.result === result) refreshTask = undefined; });
    refreshTask = { more, result };
    return result;
  }

  async function fetchDetail(item: NoticeItem): Promise<Article> {
    const previous = cache.details[item.id];
    let found: Article;
    if (item.source === 'oa') {
      const r = await oaGet(item.url);
      const parsed = parseOaDetail(pageText(r.bytes(), r.headers.get('content-type')?.[0]));
      found = { ...parsed, attachments: parsed.attachments.filter(a => safeOaUrl(a.url)) };
    } else {
      const r = await readCollege(item.url, 15_000);
      found = parseCollegeDetail(pageText(decodeBase64(r.body), r.headers.find(([k]) => k === 'content-type')?.[1]), item.url);
    }
    const detail = { html: found.html || previous?.html || '', text: found.text || previous?.text || '',
      images: found.html ? found.images : previous?.images ?? [],
      // X1: a refresh returning no attachment links must not erase the cached list.
      attachments: mergeAttachments(found.attachments, previous?.attachments ?? []) };
    cache = { ...cache, details: { ...cache.details, [item.id]: detail } };
    await save();
    return detail;
  }

  async function detail(id: string): Promise<NoticeDetail> {
    await init();
    const item = cache.items.find(i => i.id === id);
    if (!item) throw new ParseError('notice.detail', '本地没有这条通知');
    let article = cache.details[id];
    if (!article?.html && item.url) {
      let pending = pendingDetails.get(id);
      if (!pending) {
        pending = fetchDetail(item).finally(() => pendingDetails.delete(id));
        pendingDetails.set(id, pending);
      }
      try {
        article = await pending;
      } catch (error) {
        if (!article?.text && !article?.attachments.length) throw error;
      }
    }
    const current = cache.items.find(i => i.id === id) ?? item;
    return { ...current, html: article?.html ?? '', text: article?.text ?? '', attachments: article?.attachments ?? [],
      images: (article?.images ?? []).map((url, i) => ({ id: `${id}#${i}`, url })) };
  }

  async function image(id: string) {
    await init();
    const hash = id.lastIndexOf('#');
    const key = id.slice(0, hash);
    const index = id.slice(hash + 1);
    const url = /^\d+$/.test(index) && hash >= 0 ? cache.details[key]?.images[Number(index)] : undefined;
    if (!url) throw new ParseError('notice.image', '未知的通知图片');
    const bytes = safeOaUrl(url) ? (await oaGet(url)).bytes() : decodeBase64((await readCollege(url, 15_000)).body);
    return { mime: imageMime(bytes), data: encodeBase64(bytes) };
  }

  const module: SuperJLU['notices'] = {
    refresh,
    search(q) {
      const query = q.trim();
      return cache.items.filter(i => !query || i.title.includes(query) || i.dept.includes(query));
    },
    detail,
    image,
    markRead(id) {
      if (!cache.items.some(i => i.id === id && !i.read)) return;
      cache = { ...cache, items: cache.items.map(i => i.id === id ? { ...i, read: true } : i) };
      // The public API is synchronous; the integrating core can await flush().
      void save().catch(() => undefined);
    },
    async subscribe(value, sources = 'all') {
      const keyword = value.trim();
      if (!keyword) throw new ParseError('notices.subscribe', '请输入订阅关键词');
      await init();
      const existing = cache.subscriptions.find(s => s.keyword === keyword && JSON.stringify(s.sources) === JSON.stringify(sources));
      if (existing) return existing;
      const s: Subscription = { id: String(cache.nextSubscription), keyword, sources, createdAt: shanghaiTime(ctx.clock.now()) };
      cache = { ...cache, nextSubscription: cache.nextSubscription + 1, subscriptions: [...cache.subscriptions, s] };
      await save();
      return s;
    },
    async unsubscribe(id) {
      await init();
      cache = { ...cache, subscriptions: cache.subscriptions.filter(s => s.id !== id),
        items: cache.items.map(i => i.matched.includes(id) ? { ...i, matched: i.matched.filter(x => x !== id) } : i) };
      await save();
    },
    channels() {
      return [{ id: 'oa', name: '校内通知', group: '学校' }, ...[...collegeChannels.values()].map(({ id, name, group }) => ({ id, name, group }))];
    },
  };

  return Object.assign(module, {
    init, flush: () => lastSave,
    snapshot: () => ({ notices: cache.items, subscriptions: cache.subscriptions }),
    sourceUrl: (id: NoticeSource) => id === 'oa' ? OA_BASE : collegeChannels.get(id)?.url ?? '',
    async importLegacyOa(legacy: LegacyOa) {
      await init();
      const byId = new Map(cache.items.map(i => [i.id, i]));
      const details: Record<string, Article> = Object.assign(Object.create(null), cache.details);
      const channelIds = { ...cache.oaChannelById };
      for (const [channel, rows] of Object.entries(legacy.channels_items ?? {})) for (const row of rows) {
        if (!/^\d+$/.test(row.id) || byId.has(row.id)) continue;
        const url = safeOaUrl(row.url);
        channelIds[row.id] = channel;
        byId.set(row.id, { id: row.id, source: 'oa', title: row.title ?? '', dept: row.dept ?? '',
          publishedAt: cachedOaTime(row.time ?? '', legacy.channels_updated?.[channel] ?? legacy.updated),
          pinned: Boolean(row.top && legacy.pins_verified?.[channel]), read: false, matched: [], url });
        const html = cleanHtml(row.html ?? '', url || OA_BASE);
        const attachments = (row.attachments ?? []).flatMap(a => {
          const valid = legacyAttachment(a, OA_BASE);
          return valid && safeOaUrl(valid.url) ? [valid] : [];
        });
        if (html || row.text || attachments.length) details[row.id] = { html, text: row.text ?? '', attachments, images: imageLinks(html) };
      }
      cache = { ...cache, items: [...byId.values()].sort(noticeOrder), details, oaChannelById: channelIds,
        pins_verified: { ...legacy.pins_verified, ...cache.pins_verified } };
      await save();
    },
  });
}
