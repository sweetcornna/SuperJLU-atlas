import { subscriptionKey } from './subscriptions.ts';
import { flatMap, fromEntries, settleAll } from '../compat.ts';
import type { NoticeChannel, NoticeDetail, NoticeItem, NoticeMatch, NoticeQuery, NoticeSource, Subscription, SuperJLU } from '../api.ts';
import type { HostBridge } from '../host.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../internal.ts';
import type { Clock, Persist, Response, SchoolClient } from '../internal.ts';
import { anonymousGet, decodeBase64, encodeBase64 } from '../network/public-http.ts';
import { cleanHtml, httpUrl, imageLinks, legacyAttachment, mergeAttachments } from './article.ts';
import type { Article, Attachment } from './article.ts';
import { collegeChannels, parseCollegeDetail, parseCollegeList, restoreCollegeIdentity } from './college.ts';
import { noticeCatalog, noticeChannels, noticeMatchesText, noticeSource, oaChannel } from './channels.ts';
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
  readCache?: () => Promise<NoticeCache | null>;
  subscriptionId?: () => string;
  saveSubscription?: (rule: Subscription) => Promise<Subscription>;
  writeCache?: (cache: NoticeCache, refresh: boolean, previous: NoticeCache) => Promise<void>;
  claimMatches?: (cache: NoticeCache, previous: NoticeCache, candidates: NoticeMatch[]) => Promise<NoticeMatch[]>;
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
  seen?: Partial<Record<NoticeChannel, string[]>>;
  matches?: NoticeMatch[];
  claimed?: Record<string, string[]>;
}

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
const oaOrigin = new URL(OA_BASE).origin;
const referer = { Referer: OA_BASE };
const accept: [string, string][] = [['Accept', 'text/html,image/*,*/*'], ['Accept-Language', 'zh-CN,zh;q=0.9']];
const descending = (a: string, b: string) => a === b ? 0 : a > b ? -1 : 1;
const articleKey = (item: NoticeItem) => restoreCollegeIdentity(item).id;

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
  let staged = cache;
  let load: Promise<void> | undefined;
  let lastSave = Promise.resolve();
  const cursors = new Map<string, { page: number; total: number | null; more: boolean }>();
  let watching: Promise<NoticeMatch[]> | undefined;
  let watchingChannel: NoticeChannel | undefined;
  let refreshTask: { more: boolean; result: Promise<void> } | undefined;
  const pendingDetails = new Map<string, Promise<CachedArticle>>();
  const imageWorkers = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
  let imageRequest = 0;

  function init(): Promise<void> {
    return load ??= (ctx.readCache?.() ?? ctx.persist.get<NoticeCache>(cacheKey)).then(saved => {
      if (!saved) return;
      staged = saved;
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
      cache = { ...saved, oaChannelById: saved.oaChannelById ?? {}, details, items: [...items.values()].sort(noticeOrder) };
    });
  }

  function queueSave<T>(write: (snapshot: NoticeCache, previous: NoticeCache) => Promise<T>) {
    ctx.requireCurrent?.();
    const snapshot = cache, previous = staged;
    staged = snapshot;
    const run = () => write(snapshot, previous);
    const task = lastSave.then(run, run);
    lastSave = task.then(() => {}, () => {});
    return task;
  }

  function save(refresh = false) {
    return queueSave((snapshot, previous) => ctx.writeCache?.(snapshot, refresh, previous) ?? ctx.persist.set(cacheKey, snapshot));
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

  function matchedRules(item: NoticeItem, channel: NoticeChannel, body = '') {
    return cache.subscriptions.filter(rule => (!rule.channel || inChannel(item, rule.channel)) &&
      ruleHits(rule, item, rule.channel ?? channel, body).length).map(rule => rule.id);
  }

  async function refreshOa(more: boolean, channel = OA_CHANNEL, pages = 5, keyword = '', explicit = false) {
    const previous = cursors.get(channel);
    if (more && previous && !previous.more) return [];
    const start = more ? (previous?.page ?? 0) + 1 : 1;
    const items = new Map<string, NoticeItem>();
    const channelIds: Record<string, string> = {};
    const names: Record<string, string> = {};
    let cursor = start - 1;
    let next = true;
    let verified = false;
    let total = more ? previous?.total ?? null : null;
    try {
      for (let n = start; n < start + pages && next; n++) {
        const params = new URLSearchParams();
        params.append(keyword ? 'searchId' : 'channelId', keyword || channel);
        if (!keyword || n > 1) params.append('startPage', String(n));
        const data = parseOaList(await oaPage(OA_LIST + '?' + params), ctx.clock.now());
        Object.assign(names, data.channels);
        const before = items.size;
        for (const row of data.items) {
          if (!row.id || !row.url || items.has(row.id) || keyword && explicit && row.channel && row.channel !== channel) continue;
          const { id, title, dept, publishedAt, pinned } = row;
          channelIds[id] = keyword ? row.channel || channel : channel;
          items.set(id, { id, title, dept, publishedAt, source: 'oa', url: oaDetailUrl(id, row.channel || channel),
            pinned: !keyword && n === 1 && pinned, read: false, matched: [] });
        }
        if (n === 1) verified = !keyword && items.size > 0;
        cursor = n;
        if (data.totalPages !== null) total = Math.max(total ?? 0, data.totalPages);
        next = total === null ? data.items.length > 0 : n < total;
        if (total === null && next && before === items.size) break;
      }
    } catch (error) {
      if (cursor < start || !(error instanceof NetworkError)) throw error;
    } finally {
      if (cursor >= start) {
        const membership = { ...cache.oaMembership };
        for (const [id, entry] of Object.entries(channelIds)) membership[id] = [...new Set([
          ...(membership[id] ?? (cache.oaChannelById[id] ? [cache.oaChannelById[id]!] : [])), entry,
        ])];
        cache = { ...cache, oaChannelById: { ...cache.oaChannelById, ...channelIds }, oaMembership: membership,
          oaNames: { ...cache.oaNames, ...names },
          pins_verified: verified ? { ...cache.pins_verified, [channel]: true } : cache.pins_verified };
        const key = channel === OA_CHANNEL ? 'oa' : `oa:${channel}` as const;
        merge(key, [...items.values()], verified);
        if (!keyword) cursors.set(channel, { page: cursor, total, more: next });
      }
    }
    return cache.items.filter(item => item.source === 'oa' && items.has(item.id));
  }

  function inChannel(item: NoticeItem, channel: NoticeChannel) {
    if (noticeSource(channel) !== item.source) return false;
    if (item.source !== 'oa') return true;
    const id = oaChannel(channel);
    return cache.oaMembership?.[item.id]?.includes(id) ?? (cache.oaChannelById[item.id] ?? OA_CHANNEL) === id;
  }

  function merge(channel: NoticeChannel, added: NoticeItem[], verified = false) {
    const old = new Map(cache.items.map(i => [articleKey(i), i]));
    const publicIds = new Set(cache.items.map(i => i.id));
    if (verified) for (const [id, item] of old) {
      if (item.source === 'oa' && item.pinned && inChannel(item, channel)) old.set(id, { ...item, pinned: false });
    }
    for (const item of added) {
      const previous = old.get(item.id);
      // A new numeric article can share an old public row number.
      const id = previous?.id ?? (publicIds.has(item.id) ? `${item.source.slice(8)}:${item.url}` : item.id);
      publicIds.add(id);
      old.set(item.id, { ...item, id, read: previous?.read ?? false, pinned: item.pinned || (!verified && !!previous?.pinned) });
    }
    const items = [...old.values()].map(item => inChannel(item, channel) ? { ...item,
      matched: matchedRules(item, channel, cache.details[articleKey(item)]?.text),
    } : item);
    cache = { ...cache, items: items.sort(noticeOrder) };
    const addedIds = new Set(added.map(item => item.id));
    return cache.items.filter(item => addedIds.has(articleKey(item)));
  }

  async function refreshChannel(channel: NoticeChannel, more: boolean, pages?: number, keyword = '', explicit = false) {
    if (channel === 'oa' || /^oa:\d+$/.test(channel)) return refreshOa(more, oaChannel(channel), pages, keyword, explicit);
    const c = collegeChannels.get(channel as NoticeSource);
    if (!c || c.parser === 'link' || more) return [];
    const r = await readCollege(c.url, 10_000);
    const type = r.headers.find(([k]) => k === 'content-type')?.[1];
    return merge(channel, parseCollegeList(await pageText(decodeBase64(r.body), type), channel as NoticeSource));
  }

  async function refreshAll(more: boolean) {
    await init();
    const sources = [...new Set(ctx.noticeChannels?.() ?? ['oa' as const])];
    const result = await settleAll(sources.map(source => refreshChannel(source, more)));
    await save(true);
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

  async function list(query: NoticeQuery) {
    await init();
    const { channel, keyword = '', more = false, refresh: online = false, pages = 5 } = query;
    if (!Number.isSafeInteger(pages) || pages < 1) throw new ParseError('notice.channel', '页数须为正整数');
    const search = noticeSource(channel) === 'oa' ? keyword.trim() : '';
    if (online || more) {
      let found: NoticeItem[] = [];
      try { found = await refreshChannel(channel, more, pages, search, true); }
      finally { await save(true); }
      if (search) return found;
    }
    return cache.items.filter(item => inChannel(item, channel) && noticeMatchesText(item, keyword.trim()));
  }

  function watch(channel?: NoticeChannel) {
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
    const subscribed = flatMap(cache.subscriptions, rule => rule.channel ? [rule.channel] : rule.sources === 'all' ?
      ctx.noticeChannels?.() ?? ['oa'] as const : rule.sources);
    const targets = [...new Set(channel ? [channel] : subscribed.length ? subscribed : ['oa' as const])];
    const candidates: NoticeMatch[] = [];
    let hits: NoticeMatch[] = [];
    let observed = false;
    try {
      for (const target of targets) {
        const items = await refreshChannel(target, false, 1);
        observed = true;
        const earlier = cache.seen?.[target];
        const known = new Set(earlier);
        const fresh = items.filter(item => !known.has(item.id));
        cache = { ...cache, seen: { ...cache.seen, [target]: [...fresh.map(item => item.id), ...known] } };
        if (!earlier) continue;
        for (const item of fresh) {
          const body = cache.details[articleKey(item)]?.text ?? '';
          for (const rule of cache.subscriptions) {
            const words = ruleHits(rule, item, target, body);
            if (words.length) candidates.push({ ...item, ruleId: rule.id, keywordsHit: words, matchedAt: shanghaiTime(ctx.clock.now()) });
          }
        }
      }
    } finally {
      if (observed) {
        if (ctx.claimMatches) {
          hits = await queueSave((snapshot, previous) => ctx.claimMatches!(snapshot, previous, candidates));
          cache = claimNoticeMatches(cache, hits).cache;
        } else {
          ({ cache, hits } = claimNoticeMatches(cache, candidates));
          await save();
        }
        ctx.requireCurrent?.();
        await settleAll(hits.map(item => ctx.host.notify.show({ id: 'notice:' + item.ruleId + ':' + item.id,
          title: '新通知：' + item.keywordsHit.join(' / '), body: item.title, threadId: 'notices', deepLink: 'superjlu://tab/notices' })));
      }
    }
    return hits;
  }

  async function fetchDetail(item: NoticeItem): Promise<CachedArticle> {
    const key = articleKey(item);
    const previous = cache.details[key];
    let found: Article;
    if (item.source === 'oa') {
      const channel = httpUrl(item.url, OA_BASE)?.searchParams.get('channelId');
      const url = oaDetailUrl(item.id, channel || (cache.oaChannelById[item.id] ?? OA_CHANNEL));
      found = parseOaDetail(await oaPage(url));
    } else {
      const r = await readCollege(item.url, 15_000);
      found = parseCollegeDetail(await pageText(decodeBase64(r.body), r.headers.find(([k]) => k === 'content-type')?.[1]), item.url);
    }
    const attachments = mergeAttachments(found.attachments, previous?.attachments ?? []);
    const detail: CachedArticle = { html: found.html || previous?.html || '', text: found.text || previous?.text || '',
      images: found.html ? found.images : previous?.images ?? [],
      // X1: a refresh returning no attachment links must not erase the cached list.
      attachments: item.source === 'oa' ? checkedOaAttachments(attachments) : attachments,
      ...(item.source === 'oa' ? { oaVersion: OA_DETAIL_VERSION } : {}) };
    cache = { ...cache, details: { ...cache.details, [key]: detail } };
    cache.items = cache.items.map(current => current.id !== item.id ? current : { ...current,
      matched: matchedRules(current, current.source, detail.text),
    });
    await save();
    return detail;
  }

  async function detail(id: string): Promise<NoticeDetail> {
    await init();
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
    const current = cache.items.find(i => i.id === id) ?? item;
    return { ...current, html: article?.html ?? '', text: article?.text ?? '', attachments: article?.attachments ?? [],
      images: (article?.images ?? []).map((url, i) => ({ id: `${id}#${i}`, url })) };
  }

  async function image(id: string) {
    await init();
    const hash = id.lastIndexOf('#');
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

  const module: SuperJLU['notices'] = {
    refresh, list, watch,
    async matches(since = '') { await init(); return (cache.matches ?? []).filter(item => item.matchedAt > since); },
    catalog: () => noticeCatalog(cache.oaNames),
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
    async subscribe(value, sources = 'all', options) {
      const keywords = [...new Set((options?.keywords ?? [value]).map(text => text.trim()).filter(Boolean))];
      const depts = [...new Set((options?.depts ?? []).map(text => text.trim()).filter(Boolean))];
      const keyword = keywords[0] ?? '';
      if (!keyword) throw new ParseError('notices.subscribe', '请输入订阅关键词');
      await init();
      let next = cache.nextSubscription;
      while (cache.subscriptions.some(item => item.id === String(next))) next++;
      const s: Subscription = { id: ctx.subscriptionId?.() ?? String(next), keyword, sources, createdAt: shanghaiTime(ctx.clock.now()),
        ...(options?.keywords && { keywords }), ...(depts.length && { depts }), ...(options?.channel && { channel: options.channel }) };
      const key = subscriptionKey(s);
      const existing = cache.subscriptions.find(rule => subscriptionKey(rule) === key);
      if (ctx.saveSubscription) {
        const saved = await ctx.saveSubscription(s);
        const subscriptions = [...cache.subscriptions.filter(rule => subscriptionKey(rule) !== key), saved];
        cache = { ...cache, subscriptions };
        staged = { ...staged, subscriptions };
        return saved;
      }
      if (existing) return existing;
      cache = { ...cache, nextSubscription: next + 1, subscriptions: [...cache.subscriptions, s] };
      await save();
      return s;
    },
    async unsubscribe(id) {
      await init();
      cache = { ...cache, subscriptions: cache.subscriptions.filter(s => s.id !== id),
        items: cache.items.map(i => i.matched.includes(id) ? { ...i, matched: i.matched.filter(x => x !== id) } : i) };
      await save();
    },
    channels: noticeChannels,
  };

  return Object.assign(module, {
    init, flush: () => lastSave,
    snapshot: () => ({ notices: cache.items, subscriptions: cache.subscriptions }),
    sourceUrl: (id: NoticeSource) => id === 'oa' ? OA_BASE : collegeChannels.get(id)?.url ?? '',
    async importLegacyOa(legacy: LegacyOa) {
      await init();
      const byId = new Map(cache.items.map(i => [i.id, i]));
      const details: NoticeCache['details'] = Object.assign(Object.create(null), cache.details);
      const channelIds = { ...cache.oaChannelById };
      for (const [channel, rows] of Object.entries(legacy.channels_items ?? {})) for (const row of rows) {
        if (!/^\d+$/.test(row.id) || byId.has(row.id)) continue;
        const url = safeOaUrl(row.url) ? oaDetailUrl(row.id, httpUrl(row.url, OA_BASE)?.searchParams.get('channelId') || channel) : '';
        channelIds[row.id] = channel;
        byId.set(row.id, { id: row.id, source: 'oa', title: row.title ?? '', dept: row.dept ?? '',
          publishedAt: cachedOaTime(row.time ?? '', legacy.channels_updated?.[channel] ?? legacy.updated),
          pinned: Boolean(row.top && legacy.pins_verified?.[channel]), read: false, matched: [], url });
        const html = cleanHtml(row.html ?? '', url || OA_BASE);
        const attachments = flatMap((row.attachments ?? []), a => {
          const valid = legacyAttachment(a, OA_BASE);
          return valid ? [valid] : [];
        });
        if (html || row.text || attachments.length) details[row.id] = { html, text: row.text ?? '',
          attachments: checkedOaAttachments(attachments), images: imageLinks(html), oaVersion: row.dv };
      }
      cache = { ...cache, items: [...byId.values()].sort(noticeOrder), details, oaChannelById: channelIds,
        pins_verified: { ...legacy.pins_verified, ...cache.pins_verified } };
      await save();
    },
  });
}
