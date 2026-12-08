// 极简可订阅 store（实现 api.ts 的 Store<T>）：不可变更新，未变的切片保持引用，便于 UI 用 computed 切片避免重渲染。
import type { Store } from '../types.ts';

export interface WritableStore<T> extends Store<T> { set(next: T): void; update(fn: (cur: T) => T): void }

export function createStore<T>(initial: T): WritableStore<T> {
  let value = initial;
  const subs = new Set<(v: T, prev: T) => void>();
  return {
    get: () => value,
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    set(next) {
      if (Object.is(next, value)) return;
      const prev = value;
      value = next;
      for (const fn of [...subs]) { try { fn(value, prev); } catch (e) { console.error('[store] subscriber', e); } }
    },
    update(fn) { this.set(fn(value)); },
  };
}
