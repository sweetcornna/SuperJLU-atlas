// 导航模型（纯逻辑，node --test 可测）：tab + 每个 tab 一条栈；深链解析。
export const TAB_IDS = ['schedule', 'grades', 'exams', 'academic', 'rooms', 'notices', 'more'] as const;
export type TabId = (typeof TAB_IDS)[number];
export const isTab = (s: unknown): s is TabId => typeof s === 'string' && (TAB_IDS as readonly string[]).includes(s);

/** 手机底栏放不下、收在「更多」里的页面：手机上压进「更多」的栈，宽屏上是独立的 tab。 */
export const isChild = (s: unknown): s is 'exams' | 'academic' => s === 'exams' || s === 'academic';

export interface Route { name: string; params?: Record<string, string> }
export interface NavState { tab: TabId; stacks: Record<TabId, Route[]>; visited: TabId[] }
export type NavAction =
  | { type: 'tab'; tab: TabId }
  | { type: 'push'; route: Route; tab?: TabId }
  | { type: 'pop'; tab?: TabId }
  | { type: 'root'; tab?: TabId };

export function initialNav(tab: TabId = 'schedule'): NavState {
  const stacks = Object.fromEntries(TAB_IDS.map(t => [t, []])) as unknown as Record<TabId, Route[]>;
  return { tab, stacks, visited: [tab] };
}

export function navReduce(s: NavState, a: NavAction): NavState {
  switch (a.type) {
    case 'tab':
      if (a.tab === s.tab) return s.stacks[a.tab].length ? { ...s, stacks: { ...s.stacks, [a.tab]: [] } } : s; // 再点当前 tab：回到根
      return { ...s, tab: a.tab, visited: s.visited.includes(a.tab) ? s.visited : [...s.visited, a.tab] };
    case 'push': {
      const t = a.tab ?? s.tab;
      const st = s.stacks[t];
      const top = st[st.length - 1];
      if (top && top.name === a.route.name && JSON.stringify(top.params ?? {}) === JSON.stringify(a.route.params ?? {})) return s.tab === t ? s : navReduce(s, { type: 'tab', tab: t });
      const n: NavState = { ...s, stacks: { ...s.stacks, [t]: [...st, a.route] } };
      return t === s.tab ? n : navReduce(n, { type: 'tab', tab: t });
    }
    case 'pop': {
      const t = a.tab ?? s.tab;
      if (!s.stacks[t].length) return s;
      return { ...s, stacks: { ...s.stacks, [t]: s.stacks[t].slice(0, -1) } };
    }
    case 'root': {
      const t = a.tab ?? s.tab;
      return s.stacks[t].length ? { ...s, stacks: { ...s.stacks, [t]: [] } } : s;
    }
  }
}

/** 返回键/手势的导航部分：栈出栈 → 回到课表 → 未处理（false）。浮层由 overlay 先处理。 */
export function navBack(s: NavState): NavState | null {
  if (s.stacks[s.tab].length) return navReduce(s, { type: 'pop' });
  if (s.tab !== 'schedule') return navReduce(s, { type: 'tab', tab: 'schedule' });
  return null;
}

export interface DeepLink { tab: TabId; path: string[]; query: Record<string, string> }
/**
 * superjlu://tab/<id>[/<子路由>…]?k=v、superjlu://<id>/…、web-dev 下的 #/<id>/…；其它返回 null。
 * 只接受白名单 tab；路径段只允许 [a-z0-9_-]，最多 4 段。
 */
export function parseDeepLink(url: string): DeepLink | null {
  if (typeof url !== 'string' || url.length > 512) return null;
  let rest: string;
  const m = /^superjlu:\/\/(.*)$/i.exec(url.trim());
  if (m) rest = m[1]!;
  else if (url.startsWith('#/')) rest = url.slice(2);
  else return null;
  const [pathPart = '', queryPart = ''] = rest.split('?', 2);
  let segs = pathPart.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch { return '\u0000'; } });
  if (segs[0] === 'tab') segs = segs.slice(1);
  const tab = segs[0];
  if (!isTab(tab)) return null;
  const path = segs.slice(1);
  if (path.length > 4 || path.some(p => !/^[a-z0-9_-]{1,40}$/i.test(p))) return null;
  const query: Record<string, string> = {};
  // UI4-P2-3：查询键不能是 Object.prototype 上的名字（__proto__ / constructor / toString / __defineGetter__ …），否则会改原型或遮住方法
  const unsafe = (k: string) => k in Object.prototype || k === 'prototype';
  for (const kv of queryPart.split('&')) {
    if (!kv) continue;
    const [k = '', v = ''] = kv.split('=', 2);
    try { const key = decodeURIComponent(k); if (/^[a-z0-9_-]{1,24}$/i.test(key) && !unsafe(key)) query[key] = decodeURIComponent(v).slice(0, 200); } catch { /* 忽略坏编码 */ }
  }
  return { tab, path, query };
}


/**
 * 路由表查找（UI4-P2-3）：只认自有键。`name in routes` 或 `routes[name]` 会沿原型链取到 Object.prototype 上的
 * toString / constructor / __proto__ …，外部深链 superjlu://more/__proto__ 曾因此白屏。Map 直接用 get。
 */
export function lookupRoute<T>(table: Readonly<Record<string, T>> | ReadonlyMap<string, T> | undefined, name: string): T | undefined {
  if (!table || typeof name !== 'string') return undefined;
  if (table instanceof Map) return table.get(name);
  return Object.prototype.hasOwnProperty.call(table, name) ? (table as Readonly<Record<string, T>>)[name] : undefined;
}

export function toHash(s: NavState): string {
  const st = s.stacks[s.tab];
  return '#/' + [s.tab, ...st.map(r => r.name)].join('/');
}
