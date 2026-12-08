import type { Subscription } from '../api.ts';
import { canonicalChannel, schoolChannel } from './channels.ts';
import { fromEntries } from '../compat.ts';
import type { NoticeCache } from './index.ts';
import type { SavedState } from '../state.ts';

export function subscriptionKey(rule: Omit<Subscription, 'id' | 'createdAt'>): string {
  return JSON.stringify([[...rule.keywords ?? [rule.keyword]].sort(), [...rule.depts ?? []].sort(),
    rule.sources === 'all' ? 'all' : [...rule.sources].sort(), rule.channel && canonicalChannel(rule.channel)]);
}

export function canonicalNoticeRules(cache: NoticeCache): NoticeCache {
  const rules = new Map<string, Subscription>(), aliases = new Map<string, string>();
  for (const rule of cache.subscriptions) {
    const key = subscriptionKey(rule), kept = rules.get(key);
    if (kept) aliases.set(rule.id, kept.id);
    else rules.set(key, rule.channel ? { ...rule, channel: canonicalChannel(rule.channel) } : rule);
  }
  const alias = `oa:${schoolChannel}` as const;
  const { [alias]: oldSeen, ...seen } = cache.seen ?? {};
  const { items, matches, claimed } = cache;
  const subscriptions = [...rules.values()];
  const canonical = (id: string) => aliases.get(id) ?? id;
  const history = new Map<string, NonNullable<NoticeCache['matches']>[number]>();
  for (const hit of matches ?? []) {
    const ruleId = canonical(hit.ruleId), key = JSON.stringify([ruleId, hit.id]);
    if (!history.has(key)) history.set(key, { ...hit, ruleId });
  }
  const claims = new Map<string, Set<string>>();
  for (const [id, articles] of Object.entries(claimed ?? {})) {
    const key = canonical(id.endsWith(',' + JSON.stringify(alias) + ']')
      ? id.slice(0, -JSON.stringify(alias).length - 1) + '"oa"]' : id);
    claims.set(key, new Set([...claims.get(key) ?? [], ...articles]));
  }
  return {
    ...cache, subscriptions,
    items: aliases.size ? items.map(item => ({ ...item, matched: [...new Set(item.matched.map(canonical))] })) : items,
    ...(matches && { matches: [...history.values()] }),
    ...(claimed && { claimed: fromEntries([...claims].map(([id, articles]) => [id, [...articles]])) }),
    ...(oldSeen && { seen: { ...seen, oa: [...new Set([...seen.oa ?? [], ...oldSeen])] } }),
  };
}

export function canonicalSavedNotices(record: SavedState) {
  if (!record.subscriptions.length && !record.noticeMeta) return record;
  const { items, subscriptions, ...noticeMeta } = canonicalNoticeRules(noticeCache(record));
  return { ...record, notices: items, subscriptions, noticeMeta };
}

export const noticeCache = (record: SavedState): NoticeCache => ({
  details: {}, pins_verified: {}, oaChannelById: {}, nextSubscription: 1,
  ...record.noticeMeta, items: record.notices, subscriptions: record.subscriptions,
});
