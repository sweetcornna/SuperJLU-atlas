// Keep offline code usable in the mini program without modifying built-in prototypes.
export function flatMap<T, U>(items: readonly T[], map: (item: T, index: number) => readonly U[]): U[] {
  const result: U[] = [];
  items.forEach((item, index) => { for (const value of map(item, index)) result.push(value); });
  return result;
}

export function fromEntries<T>(entries: Iterable<readonly [PropertyKey, T]>): { [key: string]: T };
export function fromEntries(entries: Iterable<readonly unknown[]>): Record<string, any>;
export function fromEntries(entries: Iterable<readonly unknown[]>): Record<string, unknown> {
  const result = {};
  for (const [key, value] of entries) {
    Object.defineProperty(result, typeof key === 'symbol' ? key : String(key), { value, enumerable: true, writable: true, configurable: true });
  }
  return result;
}

export function* matchAll(text: string, pattern: RegExp) {
  const regexp = new RegExp(pattern.source, pattern.flags);
  let match: RegExpExecArray | null;
  while ((match = regexp.exec(text))) {
    yield match;
    if (!match[0]) regexp.lastIndex += regexp.unicode && (text.codePointAt(regexp.lastIndex) ?? 0) > 0xffff ? 2 : 1;
  }
}

export function settleAll<T extends readonly unknown[]>(items: T): Promise<{ -readonly [K in keyof T]: PromiseSettledResult<Awaited<T[K]>> }>;
export function settleAll(items: readonly unknown[]): Promise<PromiseSettledResult<unknown>[]> {
  return Promise.all(items.map(async item => {
    try { return { status: 'fulfilled', value: await item }; }
    catch (reason) { return { status: 'rejected', reason }; }
  }));
}
