import type { Persist } from '../internal.ts';

export interface Credential { username: string; password: string; }
export type CredentialRecord = Partial<Credential> & { accounts?: Credential[] };

export function normalizeUsername(username: string): string {
  return username.trim().replace(/@(?:mails?\.)?jlu\.edu\.cn$/i, '');
}

export function editCredentials(record: CredentialRecord | null | undefined, remember?: Credential, forget?: string): CredentialRecord | null {
  const removed = remember?.username ?? forget;
  const account = record?.username && record.password ? { username: record.username, password: record.password } : undefined;
  const accounts = (record?.accounts ?? (account ? [account] : [])).filter(entry => entry.username !== removed);
  if (remember) accounts.unshift(remember);
  return accounts.length ? { ...accounts[0], accounts } : null;
}

export class Credentials {
  #persist: Persist;
  #accounts: Credential[] = [];

  constructor(persist: Persist) { this.#persist = persist; }

  async restore(record?: CredentialRecord | null): Promise<void> {
    const saved = record === undefined ? await this.#persist.get<CredentialRecord>('credentials') : record;
    const accounts = Array.isArray(saved?.accounts) ? saved.accounts : [saved];
    const unique = new Map<string, Credential>();
    for (const entry of accounts) {
      if (typeof entry?.username !== 'string' || typeof entry.password !== 'string') continue;
      const username = normalizeUsername(entry.username);
      if (username && entry.password && !unique.has(username)) unique.set(username, { username, password: entry.password });
    }
    this.#accounts = [...unique.values()];
  }

  usernames(): string[] { return this.#accounts.map(({ username }) => username); }

  get(username: string): Credential | undefined {
    return username ? this.#accounts.find(entry => entry.username === username) : this.#accounts[0];
  }

  install(record: CredentialRecord | null): void { this.#accounts = record?.accounts ?? []; }

  next(remember?: Credential, forget?: string): CredentialRecord | null {
    return editCredentials({ accounts: this.#accounts }, remember, forget === undefined ? undefined : normalizeUsername(forget));
  }
}

export function accountId(username: string): string | undefined {
  return /^(?:19|20)\d{6,}$/.test(username) ? username : undefined;
}
export function inferredCohort(username: string | undefined): number | null {
  const match = /^(19\d{2}|20\d{2})\d+$/.exec(username ?? '');
  return match ? Number(match[1]) : null;
}
