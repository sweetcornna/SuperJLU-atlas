import type { Prefs } from '../api.ts';
import { flatMap, fromEntries } from '../compat.ts';
import { clearSessionSite } from '../net/assembly.ts';
import type { Route } from '../internal.ts';
import { blankSaved, hasLegacySchedule, restoreStatuses, type SavedState, type StateArchive } from '../state.ts';
import type { OverlayDoc } from '../timetable/overlay.ts';
import { termOverlay } from '../timetable/overlay.ts';
import { accountId, inferredCohort, type Credential } from './credentials.ts';
import { emptySession } from './sessions.ts';
import { sessionSiteIds } from './sites.ts';

export const sessionParts = ['direct', 'webvpn', 'cas', 'vpn'] as const;

function mergeLegacyOverlay(current: OverlayDoc, legacy: OverlayDoc): OverlayDoc {
  return { version: 2, terms: { ...current.terms, ...fromEntries(Object.entries(legacy.terms).map(([term, ops]) => {
    const existing = termOverlay(current, term), ids = new Set(existing.map(op => op.id));
    return [term, [...ops.filter(op => !ids.has(op.id)), ...existing]];
  })) } };
}

function takeLegacySchedule(record: SavedState, offline: SavedState): SavedState {
  return { ...record, overlay: mergeLegacyOverlay(record.overlay, offline.overlay),
    termStarts: { ...offline.termStarts, ...record.termStarts },
    overlayUndo: record.overlayUndo && { ...record.overlayUndo, before: mergeLegacyOverlay(record.overlayUndo.before, offline.overlay) } };
}

export function selectAccount(latest: StateArchive, username: string | null, route: Route, at: string) {
  const saved = latest.active;
  const previous = saved.account?.username ?? null;
  const nextProfiles = new Map(latest.inactive);
  let record = saved;
  if (previous !== username) {
    const next = nextProfiles.get(username);
    nextProfiles.delete(username);
    nextProfiles.set(previous, saved);
    const prefs = { ...saved.prefs, cohort: next?.prefs.cohort ?? null,
      defaultScheme: next?.prefs.defaultScheme ?? 'comprehensive', gpaRule: next?.prefs.gpaRule ?? saved.prefs.gpaRule };
    record = next ? { ...next, prefs } : { ...blankSaved(prefs), termSyncedAt: {} };
  }
  const offline = nextProfiles.get(null);
  if (username && hasLegacySchedule(offline) && offline.migration.scheduleOwner === username) {
    record = takeLegacySchedule(record, offline);
    nextProfiles.set(null, { ...offline, overlay: { version: 2, terms: {} }, overlayUndo: undefined,
      migration: { ...offline.migration, requiresLogin: false, scheduleClaimed: true } });
  }
  const account = username === null ? null : record.account ?? { username, studentId: accountId(username) };
  const prefs = { ...record.prefs, route,
    cohort: record.explicitCohort ? record.prefs.cohort : inferredCohort(account?.studentId ?? account?.username) };
  return { record: { ...record, account, prefs, sync: restoreStatuses(record.sync, at) }, profiles: nextProfiles };
}

export function rollbackLogin(before: StateArchive, written: StateArchive, remember?: Credential) {
  const { account } = written.active;
  const owner = account!.username;
  const previous = before.active.account?.username ?? null;
  const existing = before.inactive.find(([id]) => id === owner)?.[1];
  const offline = previous === null ? before.active : before.inactive.find(([id]) => id === null)?.[1];
  const tookLegacy = hasLegacySchedule(offline) && offline.migration.scheduleOwner === owner &&
    !hasLegacySchedule(written.inactive.find(([id]) => id === null)?.[1]);
  return (latest: StateArchive): StateArchive => {
    if ((latest.storageGeneration ?? 0) !== (written.storageGeneration ?? 0) || !latest.auth) return latest;
    const profiles = new Map(latest.inactive);
    let { credentials } = latest.auth;
    let credentialRevisions = latest.credentialRevisions;
    if (remember && credentialRevisions?.[owner] === written.loginCommit) {
      const prior = before.auth?.credentials?.accounts?.find(entry => entry.username === owner);
      const accounts = flatMap(credentials?.accounts ?? [], entry => entry.username !== owner ? [entry] : prior ? [prior] : []);
      credentials = same(credentials, written.auth?.credentials) ? before.auth?.credentials ?? null :
        accounts.length ? { ...accounts[0], accounts } : null;
      credentialRevisions = { ...credentialRevisions };
      if (before.credentialRevisions?.[owner]) credentialRevisions[owner] = before.credentialRevisions[owner];
      else delete credentialRevisions[owner];
    }
    if (latest.loginCommit !== written.loginCommit) {
      if (previous !== owner && profiles.has(owner)) {
        if (existing) profiles.set(owner, { ...profiles.get(owner)!, prefs: existing.prefs });
        else profiles.delete(owner);
      }
      return { ...latest, inactive: [...profiles], auth: { ...latest.auth, credentials }, credentialRevisions };
    }
    let { active } = latest;
    if (tookLegacy) {
      const signedOut = profiles.get(null);
      if (signedOut) profiles.set(null, { ...signedOut, overlay: offline.overlay, overlayUndo: offline.overlayUndo, migration: offline.migration });
      const original = previous === owner ? before.active : existing;
      if (original) active = { ...active, overlay: original.overlay, overlayUndo: original.overlayUndo, termStarts: original.termStarts };
    }
    if (previous !== owner) {
      if (existing) profiles.set(owner, { ...active, prefs: existing.prefs });
      const restored = profiles.get(previous) ?? before.active;
      profiles.delete(previous);
      const keys = Object.keys(written.active.prefs) as (keyof Prefs)[];
      const changes = keys.filter(key => key !== 'cohort' && !same(active.prefs[key], written.active.prefs[key]));
      const prefs = { ...restored.prefs, ...fromEntries(changes.map(key => [key, active.prefs[key]])) };
      const edited = [...new Set([...(restored.edited ?? []), ...(active.edited ?? []).filter(key => !written.active.edited?.includes(key))])];
      active = { ...restored, prefs, edited: edited.length ? edited : restored.edited };
    } else if (active.prefs.route === written.active.prefs.route) {
      active = { ...active, prefs: { ...active.prefs, route: before.active.prefs.route } };
    }

    const original = before.auth?.session ?? emptySession(active.prefs.route);
    let session = { ...(previous !== owner ? original : latest.auth.session), route: active.prefs.route };
    const revisions = { ...latest.sessionRevisions };
    for (const part of sessionParts) {
      if (previous !== owner || written.sessionRevisions?.[part] === written.loginCommit) {
        if (part in original) session[part] = original[part];
        else delete session[part];
        revisions[part] = before.sessionRevisions?.[part];
      }
    }
    session.owner = original.owner;
    if (previous !== owner || written.sessionRevisions?.cas === written.loginCommit || written.sessionRevisions?.vpn === written.loginCommit) {
      const checks = { ...session.siteChecks };
      for (const site of sessionSiteIds) {
        if (previous !== owner || (site === 'cas' || site === 'vpn') && written.sessionRevisions?.[site] === written.loginCommit) {
          if (original.siteChecks?.[site]) checks[site] = original.siteChecks[site];
          else delete checks[site];
        }
      }
      if (Object.values(checks).some(Boolean)) session.siteChecks = checks;
      else if ('siteChecks' in original) session.siteChecks = original.siteChecks;
      else delete session.siteChecks;
    }
    for (const site of sessionSiteIds) {
      if (latest.sessionClearRevisions?.[site] !== written.sessionClearRevisions?.[site]) session = clearSessionSite(session, site);
    }

    return { ...latest, active, inactive: [...profiles], auth: { session, credentials }, loginCommit: before.loginCommit,
      credentialRevisions,
      sessionRevisions: Object.values(revisions).some(Boolean) ? revisions : before.sessionRevisions,
      legacySessionHandled: before.legacySessionHandled };
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
