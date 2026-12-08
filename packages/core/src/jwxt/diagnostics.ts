import type { DiagnosticReport, DiagnosticKind } from '../api.ts';
import type { createJwxtBatch } from './index.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../internal.ts';

interface Probe {
  jwxt: ReturnType<typeof createJwxtBatch>;
  rooms(): Promise<{ fields?: unknown[] }>;
  notices(): Promise<number>;
  stats(): { requests: number; totalMs: number };
  now(): string;
}

export async function probe(ctx: Probe, kind: DiagnosticKind): Promise<DiagnosticReport> {
  const before = ctx.stats(), start = performance.now();
  const checks: Record<string, () => Promise<number>> = {
    schedule: async () => (await ctx.jwxt.fetch.schedule()).slots.length,
    calendar: async () => Number((await ctx.jwxt.fetch.calendar()).termStart !== null),
    grades: async () => (await ctx.jwxt.fetch.grades()).length,
    exams: async () => (await ctx.jwxt.fetch.exams()).length,
    gpa: async () => (await ctx.jwxt.fetch.officialGpa()).items.length,
    plan: async () => (await ctx.jwxt.fetch.plan()).courses.length,
    rooms: async () => (await ctx.rooms()).fields?.length ?? 0,
    oa: () => ctx.notices(),
  };
  const selected = kind === 'explore' ? Object.entries(checks) : [[kind, checks[kind]!]] as const;
  const result: DiagnosticReport['checks'] = [];
  for (const [check, load] of selected) {
    try {
      result.push({ name: check, state: 'ok', rows: await load() });
    } catch (error) {
      const state = error instanceof SessionExpiredError ? 'session-expired' : error instanceof ParseError ? 'parse' :
        error instanceof NetworkError ? 'network' : 'error';
      result.push({ name: check, state, ...(error instanceof NetworkError && error.status && { httpStatus: error.status }) });
    }
  }
  return { probe: kind, at: ctx.now(), requests: ctx.stats().requests - before.requests, ms: Math.round(performance.now() - start),
    checks: result };
}
