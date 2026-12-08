import { canonicalNoticeRules, subscriptionKey } from './subscriptions.ts';
import { flatMap, fromEntries, settleAll } from '../compat.ts';
import type { NoticeChannel, NoticeDetail, NoticeItem, NoticeMatch, NoticeQuery, NoticeSource, Subscription, SuperJLU } from '../api.ts';
import type { HostBridge } from '../host.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../internal.ts';
import type { Clock, Persist, Response, SchoolClient } from '../internal.ts';
import { anonymousGet, decodeBase64, encodeBase64 } from '../network/public-http.ts';
import { cleanHtml, httpUrl, imageLinks, legacyAttachment, mergeAttachments } from './article.ts';
import type { Article, Attachment } from './article.ts';
import { collegeChannels, parseCollegeDetail, parseCollegeList, restoreCollegeIdentity } from './college.ts';
import { canonicalChannel, noticeCatalog, noticeChannels, noticeMatchesText, noticeSource, oaChannel } from './channels.ts';
import { cachedOaTime, isOaImage, OA_BASE, OA_CHANNEL, OA_LIST, oaDetailUrl, oaNeedsLogin, parseOaDetail, parseOaList,
  safeOaAttachment, safeOaUrl, shanghaiTime } from './oa.ts';
import { upgradeSchoolUrl } from '../allowlist.ts';
import { portableGbDecoder } from '../net/response.ts';
import type { TransportOptions } from '../net/transport.ts';

interface Context {
  client: SchoolClient; persist: Persist; clock: Clock; host: HostBridge;
  /** The integrating core supplies the current preference on each refresh. */
  noticeChannels?: () => NoticeSource[];
  simulatorBase?: string;
  requireCurrent?: () => void;
  readCache?: () => NoticeCache;
  subscriptionId?: () => string;
  commitCache?: (reduce: NoticeReduction, removedId?: string) => Promise<void>;

}

export interface NoticeCache {
  items: NoticeItem[];
  subscriptions: Subscription[];
  details: Record<string, CachedArticle>;
  pins_verified: Record<string, boolean>;
  oaChannelById: Record<string, string>;
  nextSubscription: number;
  oaMembership?: Record<string, string[]>;
  oaNames?: Record<string, string>;
  /** 各 OA 栏目「加载更多」已经翻到的页（随缓存保存：重开 App 后从这里接着翻；刷新后回到刷新读到的页）与来源是否还有下一页。 */
  oaPages?: Record<string, OaPage>;
  seen?: Partial<Record<NoticeChannel, string[]>>;
  matches?: NoticeMatch[];
  claimed?: Record<string, string[]>;
}

export type NoticeReduction = (latest: NoticeCache) => NoticeCache;
export type NoticeRefreshResult = { hasMore: boolean } & ({ partial: true; error: unknown } | { partial?: never });
type ChannelRefresh = { reduce: NoticeReduction; found: Set<string>; failure?: { error: unknown } };
type OaPage = { page: number; total: number | null; more: boolean };
type CachedArticle = Article & { oaVersion?: number };

interface LegacyRow {
  id: string; title?: string; dept?: string; time?: string; url?: string; top?: boolean;
  text?: string; html?: string; attachments?: Attachment[]; dv?: number;
}

interface LegacyOa {
  channels_items?: Record<string, LegacyRow[]>;
  pins_verified?: Record<string, boolean>;
  channels_updated?: Record<string, string>;
  updated?: string;
}

const cacheKey = 'notices';
const OA_DETAIL_VERSION = 2;
const COLLEGE_MAX_BYTES = 2_000_000;
/** 「加载更多」一次最多翻的页数：读到的页全是已缓存条目时在本次接着往后翻，翻到这么多页为止（R13-UI2）。 */
const MORE_LIMIT = 10;
const oaOrigin = new URL(OA_BASE).origin;
const referer = { Referer: OA_BASE };
const accept: [string, string][] = [['Accept', 'text/html,image/*,*/*'], ['Accept-Language', 'zh-CN,zh;q=0.9']];
const descending = (a: string, b: string) => a === b ? 0 : a > b ? -1 : 1;
const articleKey = (item: NoticeItem) => restoreCollegeIdentity(item).id;
const isOa = (channel: string) => channel === 'oa' || /^oa:\d+$/.test(channel);

export function claimNoticeMatches(cache: NoticeCache, candidates: NoticeMatch[]) {
  const keys = new Map(cache.subscriptions.map(rule => [rule.id, subscriptionKey(rule)]));
  const claims = new Map<string, Set<string>>();
  for (const [id, articles] of Object.entries(cache.claimed ?? {})) {
    const key = keys.get(id) ?? id;
    claims.set(key, new Set([...claims.get(key) ?? [], ...articles]));
  }
  function articlesFor(key: string) {
    const articles = claims.get(key) ?? new Set<string>();
    claims.set(key, articles);
    return articles;
  }
  for (const item of cache.matches ?? []) {
    const key = keys.get(item.ruleId);
    if (key) articlesFor(key).add(articleKey(item));
  }
  const hits = candidates.filter(item => {
    const key = keys.get(item.ruleId), id = articleKey(item);
    if (!key) return false;
    const seen = articlesFor(key);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return { hits, cache: { ...cache, matches: [...hits, ...cache.matches ?? []].slice(0, 300),
    claimed: fromEntries([...claims].map(([key, seen]) => [key, [...seen]])) } };
}

export function noticeOrder(a: NoticeItem, b: NoticeItem) {
  const byDate = Number(b.pinned) - Number(a.pinned) || descending(a.publishedAt ?? '', b.publishedAt ?? '');
  if (byDate) return byDate;
  const numericId = /^(.*:)?(\d+)$/;
  const an = numericId.exec(a.id), bn = numericId.exec(b.id);
  if (a.source === b.source && an && bn && an[1] === bn[1]) {
    const aa = an[2]!.replace(/^0+/, ''), bb = bn[2]!.replace(/^0+/, '');
    return bb.length - aa.length || descending(aa, bb) || descending(a.id, b.id);
  }
  return descending(a.id, b.id);
}

async function pageText(bytes: Uint8Array, type = ''): Promise<string> {
  const utf8 = new TextDecoder().decode(bytes);
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type + ';' + utf8.slice(0, 2048))?.[1] ?? '';
  return /^(gb18030|gbk|gb2312)$/i.test(charset) || !charset && utf8.includes('\ufffd')
    ? (await portableGbDecoder('gb18030'))(bytes) : utf8;
}

function requireOk(status: number) {
  if (status < 200 || status >= 300) throw new NetworkError('http', '通知请求失败', status);
}

function checkedOaAttachments(entries: Attachment[]): Attachment[] {
  return mergeAttachments(flatMap(entries, entry => {
    const url = safeOaAttachment(entry.url);
    return url ? [{ ...entry, url }] : [];
  }));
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
  let cache: NoticeCache = { items: [], subscriptions: [], details: Object.create(null), pins_verified: {}, oaChannelById: {}, nextSubscription: 1 };
  let load: Promise<void> | undefined;
  let lastSave = Promise.resolve();
  let watching: Promise<NoticeMatch[]> | undefined;
  let watchingChannel: NoticeChannel | undefined;
  let refreshTask: { more: boolean; result: Promise<NoticeRefreshResult> } | undefined;
  const pendingDetails = new Map<string, Promise<CachedArticle>>();
  const imageWorkers = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
  let imageRequest = 0;

  const current = () => ctx.readCache?.() ?? cache;
  function init(): Promise<void> {
    if (ctx.readCache) return Promise.resolve();
    return load ??= ctx.persist.get<NoticeCache>(cacheKey).then(saved => {
      if (!saved) return;
      const items = new Map<string, NoticeItem>();
      const details: NoticeCache['details'] = Object.create(null);
      for (const old of saved.items) {
        const identity = restoreCollegeIdentity(old);
        // Keep the public ID copied into older app-state snapshots. Match and store by stable identity.
        const item = { ...old, id: old.id.length > 1024 ? identity.id : old.id, url: identity.url };
        if (!items.get(identity.id)?.read) items.set(identity.id, item.source === 'oa' &&
          !saved.pins_verified[saved.oaChannelById?.[item.id] ?? OA_CHANNEL] ? { ...item, pinned: false } : item);
        // Bodies under old row numbers have no trustworthy URL association.
        const article = saved.details?.[identity.id] ?? (old.id.length > 1024 ? saved.details?.[old.id] : undefined);
        if (article) details[identity.id] = item.source === 'oa'
          ? { ...article, attachments: checkedOaAttachments(article.attachments) } : article;
      }
      cache = canonicalNoticeRules({ ...saved, oaChannelById: saved.oaChannelById ?? {}, details, items: [...items.values()].sort(noticeOrder) });
    });
  }

  function commit(reduce: NoticeReduction, removedId?: string) {
    ctx.requireCurrent?.();
    if (ctx.commitCache) return ctx.commitCache(reduce, removedId);
    cache = reduce(cache);
    const snapshot = cache;
    const persist = () => ctx.persist.set(cacheKey, snapshot);
    const task = lastSave.then(persist, persist);
    lastSave = task;
    return task;
  }

  async function oaGet(url: string, image = false): Promise<Response> {
    ctx.requireCurrent?.();
    const raw = httpUrl(url, OA_BASE);
    if (!raw) throw new ParseError('notice.oa', 'OA 请求地址无效');
    const start = upgradeSchoolUrl(raw);
    const params = (u: URL) => JSON.stringify(Array.from(u.searchParams).sort());
    const query = params(start);
    const validate = (target: URL) => {
      if (oaNeedsLogin(target)) throw new SessionExpiredError('oa');
      if (target.origin !== oaOrigin || target.username || target.password ||
          !(image ? isOaImage(target) : target.pathname === start.pathname && params(target) === query)) {
        throw new ParseError('notice.oa', 'OA 返回了不支持的请求地址');
      }
    };
    validate(start);
    const options: TransportOptions = { site: 'oa', headers: referer, onRedirect: validate, ...(image && { maxBytes: COLLEGE_MAX_BYTES }) };
    const response = await ctx.client.request('GET', start.href, options);
    validate(new URL(response.url));
    requireOk(response.status);
    return response;
  }

  async function oaPage(url: string): Promise<string> {
    const response = await oaGet(url);
    const html = await pageText(response.bytes(), response.headers.get('content-type')?.[0]);
    if (oaNeedsLogin(new URL(response.url), html)) throw new SessionExpiredError('oa');
    return html;
  }

  async function readCollege(url: string, timeout: number) {
    ctx.requireCurrent?.();
    const target = upgradeSchoolUrl(new URL(url));
    const r = await anonymousGet(ctx.host, target.href, accept, timeout,
      u => u.protocol === 'https:' && u.origin === target.origin, ctx.simulatorBase, COLLEGE_MAX_BYTES);
    requireOk(r.status);
    return r;
  }

  function ruleHits(rule: Subscription, item: NoticeItem, channel: NoticeChannel, body: string) {
    if (rule.channel && channel !== rule.channel || rule.sources !== 'all' && !rule.sources.includes(item.source) ||
        rule.depts?.length && !rule.depts.some(dept => item.dept.includes(dept))) return [];
    return (rule.keywords ?? [rule.keyword]).filter(word => noticeMatchesText(item, word) || body.includes(word));
  }

  function matchedRules(cache: NoticeCache, item: NoticeItem, channel: NoticeChannel, body = '') {
    return cache.subscriptions.filter(rule => (!rule.channel || inChannel(cache, item, rule.channel)) &&
      ruleHits(rule, item, rule.channel ?? channel, body).length).map(rule => rule.id);
  }

  async function refreshOa(more: boolean, channel = OA_CHANNEL, pages = 5, keyword = '', explicit = false): Promise<ChannelRefresh> {
    const previous = current().oaPages?.[channel];
    if (more && previous && !previous.more) return { reduce: (latest: NoticeCache) => latest, found: new Set<string>() };
    const start = more ? (previous?.page ?? 0) + 1 : 1;
    // R13-UI2：加载更多读到的页全是已缓存的条目（刷新把游标放回前几页、学校增删让页边界移动）时不算数，本次接着往后翻，
    // 直到取到 pages 页含新通知的页、来源到底，或一次翻满 MORE_LIMIT 页（没取到新通知也按来源保留「加载更多」）
    const cached = more && !keyword ? new Set(current().items.map(articleKey)) : undefined;
    const limit = cached ? Math.max(pages, MORE_LIMIT) : pages;
    let fresh = 0;
    const items = new Map<string, NoticeItem>();
    const channelIds: Record<string, string> = {};
    const names: Record<string, string> = {};
    let cursor = start - 1;
    let next = true;
    let verified = false;
    let total = more ? previous?.total ?? null : null;
    let failure: ChannelRefresh['failure'];
    try {
      for (let n = start; n < start + limit && next && fresh < pages; n++) {
        const params = new URLSearchParams();
        params.append(keyword ? 'searchId' : 'channelId', keyword || channel);
        if (!keyword || n > 1) params.append('startPage', String(n));
        const data = parseOaList(await oaPage(OA_LIST + '?' + params), ctx.clock.now());
        Object.assign(names, data.channels);
        const before = items.size;
        let found = !cached;
        for (const row of data.items) {
          if (!row.id || !row.url || items.has(row.id) || keyword && explicit && row.channel && row.channel !== channel) continue;
          const { id, title, dept, publishedAt, pinned } = row;
          if (!cached?.has(id)) found = true;
          channelIds[id] = keyword ? row.channel || channel : channel;
          items.set(id, { id, title, dept, publishedAt, source: 'oa', url: oaDetailUrl(id, row.channel || channel),
            pinned: !keyword && n === 1 && pinned, read: false, matched: [] });
        }
        if (n === 1) verified = !keyword && items.size > 0;
        if (found) fresh++;
        cursor = n;
        if (data.totalPages !== null) total = Math.max(total ?? 0, data.totalPages);
        next = total === null ? data.items.length > 0 : n < total;
        if (total === null && next && before === items.size) break;
      }
    } catch (error) {
      if (cursor < start) throw error;
      failure = { error };
    }
    const found = new Set(items.keys());
    const reduce: NoticeReduction = latest => {
      if (cursor < start) return latest;
      const membership = { ...latest.oaMembership };
      for (const [id, entry] of Object.entries(channelIds)) membership[id] = [...new Set([
        ...(membership[id] ?? (latest.oaChannelById[id] ? [latest.oaChannelById[id]!] : [])), entry,
      ])];
      // 加载更多只往后走；刷新把翻页位置放回它读到的页（R13-UI2：学校增删通知会移动页边界，
      // 留着旧的较大页码续翻会跨过还没读到的通知——之后的加载更多重读已缓存的页时由上面接着往后翻）
      const prior = latest.oaPages?.[channel], page = more ? Math.max(prior?.page ?? 0, cursor) : cursor;
      const cache = { ...latest, oaChannelById: { ...latest.oaChannelById, ...channelIds }, oaMembership: membership,
        oaNames: { ...latest.oaNames, ...names },
        pins_verified: verified ? { ...latest.pins_verified, [channel]: true } : latest.pins_verified,
        ...(!keyword && { oaPages: { ...latest.oaPages, [channel]: { page, total,
          more: total === null ? page > cursor ? prior!.more : next : page < total } } }) };
      return merge(cache, canonicalChannel(`oa:${channel}`), [...items.values()], verified);
    };
    return { reduce, found, failure };
  }

  function inChannel(cache: NoticeCache, item: NoticeItem, channel: NoticeChannel) {
    if (noticeSource(channel) !== item.source) return false;
    if (item.source !== 'oa') return true;
    const id = oaChannel(channel);
    return cache.oaMembership?.[item.id]?.includes(id) ?? (cache.oaChannelById[item.id] ?? OA_CHANNEL) === id;
  }

  function merge(cache: NoticeCache, channel: NoticeChannel, added: NoticeItem[], verified = false) {
    const old = new Map(cache.items.map(i => [articleKey(i), i]));
    const publicIds = new Set(cache.items.map(i => i.id));
    if (verified) for (const [id, item] of old) {
      if (item.source === 'oa' && item.pinned && inChannel(cache, item, channel)) old.set(id, { ...item, pinned: false });
    }
    for (const item of added) {
      const previous = old.get(item.id);
      // A new numeric article can share an old public row number.
      const id = previous?.id ?? (publicIds.has(item.id) ? `${item.source.slice(8)}:${item.url}` : item.id);
      publicIds.add(id);
      old.set(item.id, { ...item, id, read: previous?.read ?? false, pinned: item.pinned || (!verified && !!previous?.pinned) });
    }
    const items = [...old.values()].map(item => inChannel(cache, item, channel) ? { ...item,
      matched: matchedRules(cache, item, channel, cache.details[articleKey(item)]?.text),
    } : item);
    return { ...cache, items: items.sort(noticeOrder) };
  }

  async function refreshChannel(channel: NoticeChannel, more: boolean, pages?: number, keyword = '', explicit = false): Promise<ChannelRefresh> {
    if (isOa(channel)) return refreshOa(more, oaChannel(channel), pages, keyword, explicit);
    const c = collegeChannels.get(channel as NoticeSource);
    if (!c || c.parser === 'link' || more) return { reduce: (latest: NoticeCache) => latest, found: new Set<string>() };
    const r = await readCollege(c.url, 10_000);
    const type = r.headers.find(([k]) => k === 'content-type')?.[1];
    const items = parseCollegeList(await pageText(decodeBase64(r.body), type), channel as NoticeSource);
    return { reduce: (latest: NoticeCache) => merge(latest, channel, items), found: new Set(items.map(articleKey)) };
  }

  async function refreshAll(more: boolean): Promise<NoticeRefreshResult> {
    await init();
    const sources = [...new Set(ctx.noticeChannels?.() ?? ['oa' as const])];
    const results = await settleAll(sources.map(source => refreshChannel(source, more)));
    const completed = flatMap(results, result => result.status === 'fulfilled' ? [result.value] : []);
    if (completed.length) await commit(latest => completed.reduce((cache, result) => result.reduce(cache), latest));
    const error = results.find(r => r.status === 'rejected');
    if (error?.status === 'rejected') throw error.reason;
    // 学院频道没有分页；OA 栏目看保存的翻页位置
    const pages = current().oaPages;
    const hasMore = sources.some(source => isOa(source) && !!pages?.[oaChannel(source)]?.more);
    const failure = completed.find(result => result.failure)?.failure;
    if (!failure) return { hasMore };
    if (failure.error instanceof NetworkError) return { hasMore, partial: true, error: failure.error };
    throw failure.error;
  }

  function refresh({ more = false } = {}) {
    if (refreshTask?.more === more) return refreshTask.result;
    const previous = refreshTask?.result;
    const result = (previous ? previous.then(() => refreshAll(more), () => refreshAll(more)) : refreshAll(more))
      .finally(() => { if (refreshTask?.result === result) refreshTask = undefined; });
    refreshTask = { more, result };
    return result;
  }

  async function list(query: NoticeQuery) {
    await init();
    const { channel, keyword = '', more = false, refresh: online = false, pages = 5 } = query;
    if (!Number.isSafeInteger(pages) || pages < 1) throw new ParseError('notice.channel', '页数须为正整数');
    const search = noticeSource(channel) === 'oa' ? keyword.trim() : '';
    if (online || more) {
      const result = await refreshChannel(channel, more, pages, search, true);
      await commit(result.reduce);
      if (result.failure) throw result.failure.error;
      if (search) return current().items.filter(item => result.found.has(articleKey(item)));
    }
    const cache = current();
    return cache.items.filter(item => inChannel(cache, item, channel) && noticeMatchesText(item, keyword.trim()));
  }

  function watch(channel?: NoticeChannel) {
    if (channel) channel = canonicalChannel(channel);
    if (watching && channel === watchingChannel) return watching;
    const before = watching;
    const task = (before ? before.then(() => runWatch(channel), () => runWatch(channel)) : runWatch(channel))
      .finally(() => { if (watching === task) watching = undefined; });
    watching = task;
    watchingChannel = channel;
    return task;
  }

  async function runWatch(channel?: NoticeChannel) {
    await init();
    const subscribed = flatMap(current().subscriptions, rule => rule.channel ? [rule.channel] : rule.sources === 'all' ?
      ctx.noticeChannels?.() ?? ['oa'] as const : rule.sources);
    const targets = [...new Set(channel ? [channel] : subscribed.length ? subscribed : ['oa' as const])];
    const at = shanghaiTime(ctx.clock.now());
    let hits: NoticeMatch[] = [];
    for (const target of targets) {
      const result = await refreshChannel(target, false, 1);
      let claimed: NoticeMatch[] = [];
      await commit(latest => {
        let cache = result.reduce(latest);
        if (result.failure) return cache;
        const earlier = cache.seen?.[target], known = new Set(earlier);
        const fresh = cache.items.filter(item => result.found.has(articleKey(item)) && !known.has(item.id));
        cache = { ...cache, seen: { ...cache.seen, [target]: [...fresh.map(item => item.id), ...known] } };
        const candidates: NoticeMatch[] = [];
        if (earlier) for (const item of fresh) {
          const body = cache.details[articleKey(item)]?.text ?? '';
          for (const rule of cache.subscriptions) {
            const words = ruleHits(rule, item, target, body);
            if (words.length) candidates.push({ ...item, ruleId: rule.id, keywordsHit: words, matchedAt: at });
          }
        }
        const claim = claimNoticeMatches(cache, candidates);
        claimed = claim.hits;
        return claim.cache;
      });
      if (result.failure) throw result.failure.error;
      hits = [...hits, ...claimed];
      ctx.requireCurrent?.();
      await settleAll(claimed.map(item => ctx.host.notify.show({ id: 'notice:' + item.ruleId + ':' + item.id,
        title: '新通知：' + item.keywordsHit.join(' / '), body: item.title, threadId: 'notices', deepLink: 'superjlu://tab/notices' })));
    }
    return hits;
  }

  async function fetchDetail(item: NoticeItem): Promise<CachedArticle> {
    const key = articleKey(item);
    let found: Article;
    if (item.source === 'oa') {
      const channel = httpUrl(item.url, OA_BASE)?.searchParams.get('channelId');
      const url = oaDetailUrl(item.id, channel || (current().oaChannelById[item.id] ?? OA_CHANNEL));
      found = parseOaDetail(await oaPage(url));
    } else {
      const r = await readCollege(item.url, 15_000);
      found = parseCollegeDetail(await pageText(decodeBase64(r.body), r.headers.find(([k]) => k === 'content-type')?.[1]), item.url);
    }
    let detail!: CachedArticle;
    await commit(cache => {
      const previous = cache.details[key];
      const attachments = mergeAttachments(found.attachments, previous?.attachments ?? []);
      detail = { html: found.html || previous?.html || '', text: found.text || previous?.text || '',
        images: found.html ? found.images : previous?.images ?? [],
        attachments: item.source === 'oa' ? checkedOaAttachments(attachments) : attachments,
        ...(item.source === 'oa' ? { oaVersion: OA_DETAIL_VERSION } : {}) };
      return { ...cache, details: { ...cache.details, [key]: detail },
        items: cache.items.map(entry => entry.id !== item.id ? entry : { ...entry,
          matched: matchedRules(cache, entry, entry.source, detail.text) }) };
    });
    return detail;
  }

  async function detail(id: string): Promise<NoticeDetail> {
    await init();
    const cache = current();
    const item = cache.items.find(i => i.id === id) ?? cache.items.find(i => articleKey(i) === id);
    if (!item) throw new ParseError('notice.detail', '本地没有这条通知');
    let article = cache.details[articleKey(item)];
    if (item.url && (!article?.html || item.source === 'oa' && (article.oaVersion ?? 0) < OA_DETAIL_VERSION)) {
      let pending = pendingDetails.get(id);
      if (!pending) {
        pending = fetchDetail(item).finally(() => pendingDetails.delete(id));
        pendingDetails.set(id, pending);
      }
      try {
        article = await pending;
      } catch (error) {
        if (!article?.html && !article?.text && !article?.attachments.length) throw error;
      }
    }
    const latest = current().items.find(i => i.id === id) ?? item;
    return { ...latest, html: article?.html ?? '', text: article?.text ?? '', attachments: article?.attachments ?? [],
      images: (article?.images ?? []).map((url, i) => ({ id: `${id}#${i}`, url })) };
  }

  async function image(id: string) {
    await init();
    const cache = current(), hash = id.lastIndexOf('#');
    const item = cache.items.find(item => item.id === id.slice(0, hash));
    const index = id.slice(hash + 1);
    const url = item && hash >= 0 && /^\d+$/.test(index) ? cache.details[articleKey(item)]?.images[Number(index)] : undefined;
    if (!url) throw new ParseError('notice.image', '未知的通知图片');
    const worker = imageRequest++ % imageWorkers.length;
    const pending = imageWorkers[worker]!.then(async () => {
      const bytes = safeOaUrl(url) ? (await oaGet(url, true)).bytes() : decodeBase64((await readCollege(url, 15_000)).body);
      if (bytes.length > COLLEGE_MAX_BYTES) throw new ParseError('notice.image', '通知图片超过 2 MB');
      return { mime: imageMime(bytes), data: encodeBase64(bytes) };
    });
    imageWorkers[worker] = pending.then(() => {}, () => {});
    return pending;
  }

  const module = {
    refresh, list, watch,
    async matches(since = '') { await init(); return (current().matches ?? []).filter(item => item.matchedAt > since); },
    catalog: () => noticeCatalog(current().oaNames),
    search(q) {
      const query = q.trim();
      return current().items.filter(i => !query || i.title.includes(query) || i.dept.includes(query));
    },
    detail,
    image,
    markRead(id) {
      if (!current().items.some(i => i.id === id && !i.read)) return;
      void commit(cache => ({ ...cache, items: cache.items.map(i => i.id === id ? { ...i, read: true } : i) })).catch(() => {});
    },
    async subscribe(value, sources = 'all', options) {
      const keywords = [...new Set((options?.keywords ?? [value]).map(text => text.trim()).filter(Boolean))];
      const depts = [...new Set((options?.depts ?? []).map(text => text.trim()).filter(Boolean))];
      const keyword = keywords[0] ?? '';
      if (!keyword) throw new ParseError('notices.subscribe', '请输入订阅关键词');
      await init();
      const id = ctx.subscriptionId?.(), createdAt = shanghaiTime(ctx.clock.now());
      let selected!: Subscription;
      await commit(cache => {
        let next = cache.nextSubscription;
        while (cache.subscriptions.some(item => item.id === String(next))) next++;
        const rule: Subscription = { id: id ?? String(next), keyword, sources, createdAt,
          ...(options?.keywords && { keywords }), ...(depts.length && { depts }),
          ...(options?.channel && { channel: canonicalChannel(options.channel) }) };
        const key = subscriptionKey(rule);
        const existing = cache.subscriptions.find(item => subscriptionKey(item) === key);
        selected = existing ?? rule;
        return existing ? cache : { ...cache, nextSubscription: next + 1, subscriptions: [...cache.subscriptions, rule] };
      });
      return selected;
    },
    async unsubscribe(id) {
      await init();
      await commit(cache => ({ ...cache, subscriptions: cache.subscriptions.filter(s => s.id !== id),
        items: cache.items.map(i => i.matched.includes(id) ? { ...i, matched: i.matched.filter(x => x !== id) } : i) }), id);
    },
    channels: noticeChannels,
  } satisfies SuperJLU['notices'];

  return Object.assign(module, {
    init, flush: () => lastSave,
    snapshot: () => ({ notices: current().items, subscriptions: current().subscriptions }),
    sourceUrl: (id: NoticeSource) => id === 'oa' ? OA_BASE : collegeChannels.get(id)?.url ?? '',
    async importLegacyOa(legacy: LegacyOa) {
      await init();
      await commit(cache => {
        const byId = new Map(cache.items.map(i => [i.id, i]));
        const details: NoticeCache['details'] = Object.assign(Object.create(null), cache.details);
        const channelIds = { ...cache.oaChannelById };
        const membership = { ...cache.oaMembership };
        for (const [channel, rows] of Object.entries(legacy.channels_items ?? {})) for (const row of rows) {
          if (!/^\d+$/.test(row.id)) continue;
          const url = safeOaUrl(row.url) ? oaDetailUrl(row.id, httpUrl(row.url, OA_BASE)?.searchParams.get('channelId') || channel) : '';
          const prior = channelIds[row.id];
          channelIds[row.id] ??= channel;
          membership[row.id] = [...new Set([...(membership[row.id] ?? (prior ? [prior] : [])), channel])];
          if (!byId.has(row.id)) byId.set(row.id, { id: row.id, source: 'oa', title: row.title ?? '', dept: row.dept ?? '',
            publishedAt: cachedOaTime(row.time ?? '', legacy.channels_updated?.[channel] ?? legacy.updated),
            pinned: Boolean(row.top && legacy.pins_verified?.[channel]), read: false, matched: [], url });
          const html = cleanHtml(row.html ?? '', url || OA_BASE);
          const attachments = flatMap((row.attachments ?? []), a => {
            const valid = legacyAttachment(a, OA_BASE);
            return valid ? [valid] : [];
          });
          const old = details[row.id];
          if (html || row.text || attachments.length) {
            const keep = old && (old.oaVersion ?? 0) >= (row.dv ?? 0);
            const body = (keep ? old.html || html : html || old?.html) ?? '';
            const text = (keep ? old.text || row.text : row.text || old?.text) ?? '';
            details[row.id] = { html: body, text, images: imageLinks(body), oaVersion: keep ? old.oaVersion : row.dv,
              attachments: checkedOaAttachments(mergeAttachments(old?.attachments ?? [], attachments)) };
          }
        }
        return { ...cache, items: [...byId.values()].sort(noticeOrder), details, oaChannelById: channelIds, oaMembership: membership,
          pins_verified: { ...legacy.pins_verified, ...cache.pins_verified } };
      });
    },
  });
}
