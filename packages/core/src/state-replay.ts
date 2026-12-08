import { fromEntries } from './compat.ts';
import { replayCredentials } from './state.ts';
import type { SavedState, StateArchive } from './state.ts';
import { subscriptionKey } from './notices/subscriptions.ts';
import type { SessionRecord } from './auth/sessions.ts';
import type { NoticeCache } from './notices/index.ts';

type Fields = Record<string, unknown>;
const fields = (value: unknown): value is Fields =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const ownerOf = (record: SavedState) => record.account?.username ?? null;
const members = (list: Fields[], key: string) => new Map(list.map(item => [item[key], item]));

// Replay changes by key for user-editable records, and replace fetched arrays as a unit.
function replay(base: unknown, local: unknown, latest: unknown, path = ''): unknown {
  if (base === local) return latest;
  if (fields(local) && fields(latest) && (fields(base) || base === undefined)) {
    const before = fields(base) ? base : {};
    const next = { ...latest };
    for (const key of new Set([...Object.keys(before), ...Object.keys(local)])) {
      if (before[key] === local[key]) continue;
      if (Object.prototype.hasOwnProperty.call(local, key)) next[key] = replay(before[key], local[key], latest[key], path ? path + '.' + key : key);
      else delete next[key];
    }
    return next;
  }
  if (Array.isArray(local) && Array.isArray(latest) && (Array.isArray(base) || base === undefined)) {
    const before = base ?? [];
    const key = /^(?:overlay\.terms\.|schemes$|notices$|subscriptions$|noticeCache\.(?:items|subscriptions)$)/.test(path) ? 'id' : undefined;
    if (key) {
      const old = members(before, key), changed = members(local, key), next = members(latest, key);
      for (const id of old.keys()) if (!changed.has(id)) next.delete(id);
      for (const [id, item] of changed) {
        if (equal(old.get(id), item)) continue;
        next.set(id, replay(old.get(id), item, next.get(id)) as Fields);
      }
      return [...next.values()];
    }
    if (/^notice(?:Meta|Cache)\.oaMembership\./.test(path)) {
      return [...new Set([...latest, ...local])];
    }
    if (/^(?:direct|webvpn|vpn|cas)\.cookies$/.test(path)) {
      const keyed = (cookies: Fields[]) => new Map(cookies.map(cookie => [JSON.stringify([cookie.name, cookie.domain, cookie.path]), cookie]));
      const old = keyed(before), next = keyed(latest), changed = keyed(local);
      for (const id of old.keys()) if (!changed.has(id)) next.delete(id);
      for (const [id, item] of changed) if (!equal(old.get(id), item)) next.set(id, item);
      return [...next.values()];
    }
    if (path === 'edited' || /^(?:noticeMeta|noticeCache)\.seen\./.test(path)) {
      return [...new Set([...latest.filter(item => !before.includes(item) || local.includes(item)), ...local])];
    }
  }
  return equal(base, local) ? latest : local;
}

export function canonicalNoticeRules(cache: NoticeCache, preferred = cache.subscriptions): NoticeCache {
  const rules = new Map<string, NoticeCache['subscriptions'][number]>();
  for (const rule of preferred) {
    const key = subscriptionKey(rule);
    if (!rules.has(key)) rules.set(key, rule);
  }
  const aliases = new Map<string, string>();
  for (const rule of cache.subscriptions) {
    const key = subscriptionKey(rule), kept = rules.get(key);
    if (kept) aliases.set(rule.id, kept.id);
    else rules.set(key, rule);
  }
  if (![...aliases].some(([id, kept]) => id !== kept)) return { ...cache, subscriptions: [...rules.values()] };
  const canonical = (id: string) => aliases.get(id) ?? id;
  const matches = new Map((cache.matches ?? []).map(hit => {
    const ruleId = canonical(hit.ruleId);
    return [JSON.stringify([ruleId, hit.id]), { ...hit, ruleId }] as const;
  }));
  const claimed = new Map<string, Set<string>>();
  for (const [id, articles] of Object.entries(cache.claimed ?? {})) {
    const rule = canonical(id);
    claimed.set(rule, new Set([...claimed.get(rule) ?? [], ...articles]));
  }
  return { ...cache, subscriptions: [...rules.values()], matches: [...matches.values()],
    claimed: fromEntries([...claimed].map(([id, articles]) => [id, [...articles]])),
    items: cache.items.map(item => ({ ...item, matched: [...new Set(item.matched.map(canonical))] })) };
}

export function replayNoticeCache(base: NoticeCache, local: NoticeCache, latest: NoticeCache): NoticeCache {
  const merged = replay(base, local, latest, 'noticeCache') as NoticeCache;
  const existing = new Map(latest.subscriptions.map(rule => [rule.id, rule]));
  return canonicalNoticeRules({ ...merged, matches: latest.matches, claimed: latest.claimed },
    merged.subscriptions.filter(rule => existing.has(rule.id)));
}

export function replaySession(base: SessionRecord | undefined, local: SessionRecord, latest: SessionRecord | undefined): SessionRecord {
  return base && latest ? replay(base, local, latest) as SessionRecord : local;
}

function replayProfile(base: SavedState | undefined, local: SavedState, latest: SavedState | undefined): SavedState {
  const next = replay(base, local, latest) as SavedState;
  if (base && latest && local.term !== latest.term) {
    // Terms contain several coordinated fields. An old request may complete after another
    // instance switched semesters. Never apply that request to the new active term.
    const chosen = latest.term === base.term ? local : latest;
    if (chosen === latest && local.term) {
      const previous = next.history?.[local.term];
      const syncedAt = { ...previous?.syncedAt };
      const refreshed = (key: 'schedule' | 'calendar' | 'adjustments' | 'exams', value: unknown) => {
        const at = local.termSyncedAt?.[key];
        if (!at || value == null || local.sync[key].status !== 'ok' || (local.sync[key] === base.sync[key] && local.term === base.term)) return false;
        syncedAt[key] = at;
        return true;
      };
      const archived = { ...previous,
        ...(refreshed('schedule', local.schoolSlots) && { schedule: { term: local.term, slots: local.schoolSlots } }),
        ...(refreshed('calendar', local.schoolCalendar) && { calendar: local.schoolCalendar! }),
        ...(refreshed('adjustments', local.adjustments) && { adjustments: local.adjustments }),
        ...(refreshed('exams', local.exams) && { exams: local.exams }),
      };
      if (Object.keys(archived).length) next.history = { ...next.history, [local.term]: { ...archived, syncedAt } };
    }
    Object.assign(next, {
      term: chosen.term, termSyncedAt: chosen.termSyncedAt, schoolSlots: chosen.schoolSlots, schoolCalendar: chosen.schoolCalendar,
      adjustments: chosen.adjustments, exams: chosen.exams,
      sync: { ...next.sync, schedule: chosen.sync.schedule, calendar: chosen.sync.calendar,
        adjustments: chosen.sync.adjustments, exams: chosen.sync.exams },
    });
  }
  if (latest && local.overlayUndo && !equal(local.overlayUndo, base?.overlayUndo)) {
    next.overlayUndo = { ...local.overlayUndo, before: latest.overlay };
  }
  return next;
}

export function replayArchive(base: StateArchive, local: StateArchive, latest: StateArchive): StateArchive {
  const profiles = (archive: StateArchive) => new Map([...archive.inactive, [ownerOf(archive.active), archive.active]]);
  const before = profiles(base), next = profiles(latest);
  for (const [owner, record] of profiles(local)) {
    if (record !== before.get(owner)) next.set(owner, replayProfile(before.get(owner), record, next.get(owner)));
  }
  const activeOwner = ownerOf(local.active) === ownerOf(base.active) ? ownerOf(latest.active) : ownerOf(local.active);
  const active = next.get(activeOwner)!;
  next.delete(activeOwner);
  return { ...latest, active, inactive: [...next],
    migrationOwner: local.migrationOwner === base.migrationOwner ? latest.migrationOwner : local.migrationOwner,
    auth: local.auth === base.auth || !local.auth ? latest.auth : {
      session: latest.auth && !equal(base.sessionClearRevisions, latest.sessionClearRevisions) ? latest.auth.session :
        replaySession(base.auth?.session, local.auth.session, latest.auth?.session),
      credentials: replayCredentials(base.auth?.credentials, local.auth.credentials, latest.auth?.credentials,
        undefined, username => base.credentialRevisions?.[username] === latest.credentialRevisions?.[username]),
    },
    credentialRevisions: latest.credentialRevisions,
    legacyMigrationBlocked: local.legacyMigrationBlocked || latest.legacyMigrationBlocked,
    legacySessionHandled: local.legacySessionHandled || latest.legacySessionHandled,
    forgotten: [...new Set([...latest.forgotten ?? [], ...local.forgotten ?? []])],
    storageReset: equal(local.storageReset, base.storageReset) ? latest.storageReset : local.storageReset,
  };
}
