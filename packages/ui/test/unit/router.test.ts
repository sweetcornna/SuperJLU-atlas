import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialNav, navBack, navReduce, parseDeepLink, toHash, TAB_IDS } from '../../src/app/router.ts';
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
