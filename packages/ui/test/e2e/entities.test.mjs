// UI4-P2-4：WebView 构建把核心的 HTML 实体全表（packages/core/src/html/entities.ts）换成 DOM 解析的替身（src/app/entities-dom.ts）。
// 差分测试：同一份 html/index.ts 分别配原表与替身，在 Chromium 与 WebKit 里逐键比对全表、随机名字与 decodeEntities 的随机输入。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { join } from 'node:path';
import { launch, canLaunch } from './helpers.mjs';
import { UI, entitiesPlugin, legacyEntityNames } from '../../scripts/build.mjs';

const CORE = join(UI, '../core/src');
const p = s => JSON.stringify(s.split('\\').join('/'));
let chromium, webkit, code;
before(async () => {
  chromium = await launch();
  if (await canLaunch('webkit')) webkit = await launch('webkit');
  const iife = async (contents, plugins) => (await build({ stdin: { contents, resolveDir: UI, loader: 'js' }, bundle: true, format: 'iife', write: false, plugins, target: 'es2022', logLevel: 'silent' })).outputFiles[0].text;
  // 替身：经 entitiesPlugin（发布构建用的同一个插件）解析 html/index.ts，再单独拿一份 Proxy 做逐键比对
  const stub = await iife(`import { decodeEntities } from ${p(join(CORE, 'html/index.ts'))};
    import { createNamed } from ${p(join(UI, 'src/app/entities-dom.ts'))};
    window.__stub = { decode: decodeEntities, named: createNamed(${JSON.stringify(legacyEntityNames().join(' '))}) };`, [entitiesPlugin()]);
  const real = await iife(`import { decodeEntities } from ${p(join(CORE, 'html/index.ts'))};
    import { named } from ${p(join(CORE, 'html/entities.ts'))};
    window.__real = { decode: decodeEntities, named };`, []);
  assert.ok(!stub.includes('"AElig;"'), '替身构建里不应再有原表');
  assert.ok(real.includes('AElig;'), '对照构建要带原表');
  code = { stub, real };
});
after(async () => { await chromium?.close(); await webkit?.close(); });

function differential() {
  const stub = window.__stub, real = window.__real;
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const keys = Object.keys(real.named);
  const bad = [];
  for (const k of keys) if (!own(stub.named, k) || stub.named[k] !== real.named[k]) bad.push('key ' + k);
  // 负样本：每个键的变形 + 随机名字（带/不带分号）+ 原型链名字
  let s = 12345;
  const rnd = n => { s = (s * 1103515245 + 12345) >>> 0; return s % n; };
  const AL = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const probes = ['__proto__', 'constructor', 'toString', 'toString;', 'hasOwnProperty;', 'valueOf', '', ';', 'amp;;', '&amp;', 'a b;', 'x'.repeat(40) + ';'];
  for (const k of keys) {
    const base = k.endsWith(';') ? k.slice(0, -1) : k;
    probes.push(base, base + ';', base + 'x;', base + 'X', base.toUpperCase() + ';', base.toLowerCase() + ';', base.slice(0, -1) + ';', base + '1;', 'x' + base + ';');
  }
  for (let i = 0; i < 20000; i++) { let n = AL[rnd(52)]; const len = rnd(8); for (let j = 0; j < len; j++) n += AL[rnd(62)]; probes.push(rnd(2) ? n + ';' : n); }
  // 值只在 hasOwnProperty 为真时比较（核心只在 hasOwnProperty.call 之后才读值，构建期 checkEntityUsage 校验用法）；
  // 非成员时替身一律返回 undefined（原表会沿原型链返回 toString 等函数，核心读不到这一步）
  for (const n of probes) if (own(stub.named, n) !== own(real.named, n) || (own(real.named, n) ? stub.named[n] !== real.named[n] : stub.named[n] !== undefined)) bad.push('probe ' + JSON.stringify(n) + ' stub=' + JSON.stringify(stub.named[n]) + ' real=' + JSON.stringify(real.named[n]));
  // decodeEntities 随机输入（含属性模式）：两份实现输出必须完全一致
  const frags = ['&', ';', '#', 'x', 'X', '0', '9', '1F', 'amp', 'lt', 'not', 'notin', 'copy', 'AElig', 'Aacute', 'frac12', 'nbsp', 'zwj', 'gt', 'quot', 'QUOT', 'ampx', 'a', 'Z', '=', ' ', '<', '中', '&#', '&#x', '&#128;', '&#xD800;', '&#0;', '&#1114112;'];
  for (let i = 0; i < 20000; i++) {
    let t = ''; const len = 1 + rnd(10);
    for (let j = 0; j < len; j++) t += frags[rnd(frags.length)];
    for (const attr of [false, true]) if (stub.decode(t, attr) !== real.decode(t, attr)) bad.push('decode ' + JSON.stringify(t) + ' attr=' + attr);
  }
  return { keys: keys.length, legacy: keys.filter(k => !k.endsWith(';')).length, probes: probes.length, bad: bad.slice(0, 20), badCount: bad.length };
}

for (const kind of ['chromium', 'webkit']) {
  test(`UI4-P2-4 实体表 DOM 替身与原表逐键等价、decodeEntities 随机输入一致（${kind}）`, async t => {
    const b = kind === 'webkit' ? webkit : chromium;
    if (!b) return t.skip('没有 WebKit');
    const page = await b.newPage();
    await page.setContent('<!doctype html><title>entities</title>');
    await page.addScriptTag({ content: code.real });
    await page.addScriptTag({ content: code.stub });
    const t0 = Date.now();
    const r = await page.evaluate(differential);
    t.diagnostic(`${kind}：${r.keys} 个键（legacy ${r.legacy}），${r.probes} 个名字探针 + 4 万次 decode，${Date.now() - t0} ms`);
    assert.deepEqual(r.bad, [], '不一致 ' + r.badCount + ' 处');
    assert.ok(r.keys > 2000 && r.legacy > 100, '原表规模不对：' + r.keys + '/' + r.legacy);
    // 耗时：约 1 MB、含大量命名/数字实体的通知正文，替身与原表各解码一遍（首次解码各名字要走一次 DOM，之后命中缓存）
    const perf = await page.evaluate(() => {
      const unit = '<p>&nbsp;&lt;通知&gt; &amp; &copy; &ldquo;引号&rdquo; &mdash; &#x4E2D;&#25991; &times; &frac12; &hellip; a&b c&notit; &Aacute;&eacute;</p>\n';
      const doc = unit.repeat(Math.ceil(1_000_000 / unit.length));
      const time = f => { const t = performance.now(); const out = f(doc); return [performance.now() - t, out.length]; };
      const [ts, ls] = time(window.__stub.decode), [tr, lr] = time(window.__real.decode);
      return { bytes: doc.length, stubMs: +ts.toFixed(1), realMs: +tr.toFixed(1), same: ls === lr && window.__stub.decode(doc) === window.__real.decode(doc) };
    });
    t.diagnostic(`${kind}：解码 ${perf.bytes} 字符 替身 ${perf.stubMs} ms / 原表 ${perf.realMs} ms`);
    assert.ok(perf.same, '大文档解码结果不一致');
    assert.ok(perf.stubMs < Math.max(250, perf.realMs * 3), '替身明显更慢：' + JSON.stringify(perf));
    await page.close();
  });
}
