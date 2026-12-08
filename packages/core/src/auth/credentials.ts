import type { Persist } from '../internal.ts';

interface Credential { username: string; password: string; }
type Saved = Partial<Credential> & { accounts?: Credential[] };

export function normalizeUsername(username: string): string {
  return username.trim().replace(/@(?:mails?\.)?jlu\.edu\.cn$/i, '');
}

export class Credentials {
  #persist: Persist;
  #accounts: Credential[] = [];
  #writes: Promise<void> = Promise.resolve();

  constructor(persist: Persist) { this.#persist = persist; }

  async restore(): Promise<void> {
    const saved = await this.#persist.get<Saved>('credentials');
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

  #save(): Promise<void> {
    const accounts = this.#accounts;
    const result = this.#writes.then(() => accounts.length
      ? this.#persist.set('credentials', { ...accounts[0], accounts })
      : this.#persist.delete('credentials'));
    this.#writes = result.catch(() => {});
    return result;
  }

  remember(credential: Credential): Promise<void> {
    this.#accounts = [credential, ...this.#accounts.filter(entry => entry.username !== credential.username)];
    return this.#save();
  }

  forget(username: string): Promise<void> {
    this.#accounts = this.#accounts.filter(entry => entry.username !== normalizeUsername(username));
    return this.#save();
  }
}
