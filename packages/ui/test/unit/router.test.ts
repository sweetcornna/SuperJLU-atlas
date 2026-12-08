import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialNav, lookupRoute, navBack, navReduce, parseDeepLink, toHash, TAB_IDS } from '../../src/app/router.ts';
import { rng } from './prng.ts';

test('tab 切换记录已访问页（保持 DOM 的依据），再点当前 tab 回到根', () => {
  let s = initialNav();
  s = navReduce(s, { type: 'tab', tab: 'grades' });
  s = navReduce(s, { type: 'tab', tab: 'schedule' });
  assert.deepEqual(s.visited, ['schedule', 'grades']);
  s = navReduce(s, { type: 'push', route: { name: 'about' }, tab: 'more' });
  assert.equal(s.tab, 'more');
  assert.equal(s.stacks.more.length, 1);
  assert.equal(navReduce(s, { type: 'push', route: { name: 'about' } }), s, '重复 push 同一路由无效');
  assert.equal(toHash(s), '#/more/about');
  s = navReduce(s, { type: 'tab', tab: 'more' });
  assert.equal(s.stacks.more.length, 0);
});

test('返回：先出栈，再回课表，最后交给原生', () => {
  let s = navReduce(initialNav(), { type: 'push', route: { name: 'about' }, tab: 'more' });
  s = navBack(s)!; assert.deepEqual([s.tab, s.stacks.more.length], ['more', 0]);
  s = navBack(s)!; assert.equal(s.tab, 'schedule');
  assert.equal(navBack(s), null);
});

test('深链解析', () => {
  assert.deepEqual(parseDeepLink('superjlu://tab/grades'), { tab: 'grades', path: [], query: {} });
  assert.deepEqual(parseDeepLink('superjlu://schedule/week/5'), { tab: 'schedule', path: ['week', '5'], query: {} });
  assert.deepEqual(parseDeepLink('#/more/about?x=1'), { tab: 'more', path: ['about'], query: { x: '1' } });
  assert.deepEqual(parseDeepLink('SUPERJLU://tab/grades?scheme=%E4%BF%9D%E7%A0%94'), { tab: 'grades', path: [], query: { scheme: '保研' } });
  assert.equal(parseDeepLink('superjlu://tab/evil'), null);
  assert.equal(parseDeepLink('https://example.com/#/grades'), null);
  assert.equal(parseDeepLink('superjlu://schedule/<script>'), null);
  assert.equal(parseDeepLink('superjlu://schedule/a/b/c/d/e'), null);
});

test('深链模糊测试：任意字符串不抛异常，结果只含白名单 tab 与安全路径', () => {
  const r = rng(5);
  const parts = ['superjlu://', 'tab/', 'schedule', 'grades', '/', '?', '&', '=', '%', '%E4', '..', '#/', 'more', 'x', '\u0000', ' ', 'week', '5'];
  for (let i = 0; i < 20000; i++) {
    let u = '';
    const n = Math.floor(r() * 12);
    for (let k = 0; k < n; k++) u += parts[Math.floor(r() * parts.length)];
    const d = parseDeepLink(u);
    if (d) { assert.ok(TAB_IDS.includes(d.tab)); for (const p of d.path) assert.match(p, /^[a-z0-9_-]+$/i); }
  }
});


// ---------- UI4-P2-3：深链注入（__proto__ / constructor / toString …）----------
const PROTO_NAMES = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', '__defineGetter__', '__lookupSetter__', 'prototype'];

test('UI4-P2-3 路由表查找只认自有键：原型链上的名字一律找不到', () => {
  const routes = { about: 'A', privacy: 'P' };
  assert.equal(lookupRoute(routes, 'about'), 'A');
  for (const n of PROTO_NAMES) assert.equal(lookupRoute(routes, n), undefined, n);
  assert.equal(lookupRoute(undefined, 'about'), undefined);
  assert.equal(lookupRoute(new Map([['day', 1]]), 'day'), 1);
  assert.equal(lookupRoute(new Map([['day', 1]]), 'constructor'), undefined);
});

test('UI4-P2-3 深链查询参数不污染原型、不产生原型链名字的键', () => {
  const d = parseDeepLink('superjlu://rooms/day/x?__proto__=evil&constructor=1&prototype=2&d=2026-10-27')!;
  assert.ok(d);
  assert.equal(Object.getPrototypeOf(d.query), Object.prototype);
  assert.deepEqual(Object.keys(d.query), ['d']);
  assert.equal(({} as Record<string, unknown>).evil, undefined);
  const e = parseDeepLink('superjlu://more?%5F%5Fproto%5F%5F=x')!;
  assert.deepEqual(Object.keys(e.query), []);
});

test('UI4-P2-3 深链模糊：编码字符、原型名、超长、坏编码都不抛异常；能解析的路径段只含安全字符，路由查找不会落到原型上', () => {
  const r = rng(42);
  const junk = ['/', '?', '&', '=', '%', '%5F', '%2F', '%00', '%E4%BF', '%ZZ', '..', '\\', ' ', '\u0000', '\uD800', '#'];
  const segs = ['day', 'about', 'detail', 'manage', 'week', '5', 'x', '%5F%5Fproto%5F%5F', 'a%2Fb', '%E4%BF%9D', ...PROTO_NAMES, ...junk];
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)]!;
  const table = { about: 1, privacy: 2, network: 3, widgets: 4, detail: 5, manage: 6, day: 7 };
  let parsed = 0;
  for (let i = 0; i < 30000; i++) {
    // 结构化生成（前缀 + tab + 若干段 + 查询串），再随机插入垃圾，保证大部分样本能走到解析与查找
    let u = pick(['superjlu://', 'SUPERJLU://', 'superjlu://tab/', '#/', '', 'superjlu:/']) + pick(['more', 'notices', 'rooms', 'schedule', 'grades', 'evil', '']);
    const n = Math.floor(r() * 6);
    for (let k = 0; k < n; k++) u += '/' + pick(segs);
    if (r() < 0.5) { u += '?'; const q = Math.floor(r() * 4); for (let k = 0; k < q; k++) u += (k ? '&' : '') + pick([...PROTO_NAMES, 'd', 'x', '%5F%5Fproto%5F%5F', 'constructor%00']) + '=' + pick(segs); }
    if (r() < 0.1) { const at = Math.floor(r() * u.length); u = u.slice(0, at) + pick(junk) + u.slice(at); }
    if (r() < 0.02) u += 'a'.repeat(400 + Math.floor(r() * 400));
    const d = parseDeepLink(u);
    if (!d) continue;
    parsed++;
    assert.ok(TAB_IDS.includes(d.tab));
    assert.ok(d.path.length <= 4);
    for (const p of d.path) { assert.match(p, /^[a-z0-9_-]{1,40}$/i); const hit = lookupRoute(table, p); assert.ok(hit === undefined || Object.hasOwn(table, p)); }
    assert.equal(Object.getPrototypeOf(d.query), Object.prototype);
    for (const k of Object.keys(d.query)) { assert.ok(!PROTO_NAMES.includes(k), k); assert.ok(d.query[k]!.length <= 200); }
  }
  assert.ok(parsed > 1000, '生成的样本里要有足够多能解析的链接：' + parsed);
  assert.equal(parseDeepLink('superjlu://more/' + 'a'.repeat(600)), null, '超长整体拒绝');
  assert.equal(({} as Record<string, unknown>).evil, undefined);
});
