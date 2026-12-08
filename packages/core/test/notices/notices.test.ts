import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { upgradeSchoolUrl } from '../../src/allowlist.ts';
import type { NoticeCache } from '../../src/notices/index.ts';
import { createNoticesModule } from '../../src/notices/index.ts';
import { createNetwork } from '../../src/net/index.ts';
import { createSuperJLU } from '../../src/app.ts';
import { blankSaved, STATE_KEY } from '../../src/state.ts';
import { cleanHtml } from '../../src/notices/article.ts';
import { collegeChannels, parseCollegeList } from '../../src/notices/college.ts';

import { OA_BASE, parseOaTime } from '../../src/notices/oa.ts';
import { makeCasHost, makeHost } from '../app/fake.ts';
import { fakeClient, fakeHost, memory, now, response } from '../network/fake.ts';
import { budget } from '../budget.ts';

const page = (name: string) => readFileSync(new URL('../../../../tests/fixtures/' + name, import.meta.url), 'utf8');
const anchors = (id: number, title: string, time = '昨天 08:20') =>
  `<tr><td><a class="font14" href="PortalInformation!getInformation.action?id=${id}&amp;channelId=179577">${title}</a>
    <a href="#">学生处</a><span>${time}</span></td></tr>`;
const emptyHost = fakeHost(async req => { throw new Error(req.url); });

test('X1：更新缓存详情时空附件结果保留有效的相对链接', async () => {
  const persist = memory();
  const mod = createNoticesModule({
    client: fakeClient({ request: async (_method, url) => response('<div class="content_font">正文</div>', url) }),
    persist, clock: { now }, host: emptyHost,
  });
  await mod.importLegacyOa({ channels_items: { '179577': [{
    id: '2', title: '奖学金评审', dept: '学生处', time: '今天 15:00', top: true,
    url: 'x?id=2', text: '旧正文', attachments: [
      { name: '附件.docx', url: 'rd/download/attachdownload.jsp?res=abc' },
      { name: '外站', url: 'https://evil.example/x' },
    ],
  }] } });
  assert.equal(mod.search('')[0]?.publishedAt, null);
  assert.equal(mod.search('')[0]?.pinned, false);
  const result = await mod.detail('2');
  assert.equal(result.text, '正文');
  assert.deepEqual(result.attachments, [{ name: '附件.docx', url: OA_BASE + 'rd/download/attachdownload.jsp?res=abc' }]);
});

test('ui-B2：刷新匹配并持久化；翻页不确认置顶，刷新首页可取消旧置顶', async () => {
  let first = () => anchors(1, '[置顶] 奖学金通知').replace('179577', '179579') + '共 6 页';
  const client = fakeClient({ request: async (method, url) => {
    assert.equal(method, 'GET');
    const n = Number(new URL(url).searchParams.get('startPage'));
    return response(n === 1 ? first() : anchors(n, '讲座'), url);
  } });
  const persist = memory();
  const ctx = { client, persist, clock: { now }, host: emptyHost };
  const mod = createNoticesModule(ctx);
  const sub = await mod.subscribe('奖学金', ['oa']);
  await mod.refresh();
  assert.deepEqual(mod.search('奖学金')[0]?.matched, [sub.id]);
  assert.equal(mod.search('').length, 5);
  await mod.refresh({ more: true });
  assert.equal(mod.search('奖学金')[0]?.pinned, true);
  mod.markRead('1');
  await mod.flush();
  first = () => anchors(7, '公告') + '共 1 页';
  await mod.refresh();
  const reopened = createNoticesModule(ctx);
  await reopened.init();
  const previous = reopened.search('奖学金')[0]!;
  assert.deepEqual([previous.matched, previous.read, previous.pinned], [[sub.id], true, false]);
});

test('北京时间在跨日及跨年边界修正相对时间', () => {
  assert.equal(parseOaTime('昨天 8:01', now()), '2026-11-01T08:01');
  assert.equal(parseOaTime('12-31', new Date('2026-12-31T17:00:00Z')), '2026-12-31');
});

test('OA 图片经过同一路由，按字节确定类型；学院匿名直连', async () => {
  const college = page('college/csw_xytz.html');
  const client = fakeClient({
    route: 'webvpn',
    async request(method, url, options) {
      assert.equal(method, 'GET');
      assert.equal(options?.site, 'oa');
      assert.equal(new URL(url).hostname, 'oa.jlu.edu.cn');
      if (url.includes('jldxList')) return response(anchors(5, '图片'), url);
      if (url.includes('getInformation')) return response('<div class=content_font><img src="http://oa.jlu.edu.cn/defaultroot/upload/a.png"></div>', url);
      return { ...response('', url), bytes: () => Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10) };
    },
  });
  const host = fakeHost(async req => {
    assert.equal(new URL(req.url).hostname, 'csw.jlu.edu.cn');
    assert.ok(req.headers.every(([k]) => k.toLowerCase() !== 'cookie'));
    return { url: req.url, status: 200, headers: [], body: Buffer.from(college).toString('base64') };
  });
  const mod = createNoticesModule({ client, host, persist: memory(), clock: { now }, noticeChannels: () => ['oa', 'college:csw-xytz'] });
  await mod.refresh();
  assert.equal(mod.search('').filter(x => x.source === 'college:csw-xytz').length, 15);
  const d = await mod.detail('5');
  assert.equal(d.images[0]?.url, OA_BASE + 'upload/a.png');
  assert.deepEqual(await mod.image(d.images[0]!.id), { mime: 'image/png', data: 'iVBORw0KGgo=' });
});

test('旧缓存中逐个栏目确认置顶，刷新校内通知后保留其它栏目的置顶', async () => {
  const persist = memory();
  const ctx = { client: fakeClient({ request: async (_, url) => response(anchors(5, '新通知') + '共 1 页', url) }),
    host: emptyHost, persist, clock: { now } };
  const mod = createNoticesModule(ctx);
  await mod.importLegacyOa({
    channels_items: { '179577': [{ id: '1', title: '校内', top: true }],
      '179578': [{ id: '2', title: '讲座', top: true }] },
    pins_verified: { '179577': true, '179578': true },
  });
  await mod.refresh();
  const next = createNoticesModule(ctx);
  await next.init();
  assert.equal(next.search('校内')[0]?.pinned, false);
  assert.equal(next.search('讲座')[0]?.pinned, true);
});

test('REV2-4 a later OA outage saves successful pages and resumes at the failed page', async () => {
  const calls: number[] = [];
  let outage = true;
  const client = fakeClient({ async request(_, url) {
    const n = Number(new URL(url).searchParams.get('startPage'));
    calls.push(n);
    if (n === 1) return response(page('oa_live_p1.html').replace(/共\s*\d+\s*页/g, '共 2 页') + '共 2 页', url);
    return outage ? response('', url, 503) : response(anchors(22, '第二页') + '共 2 页', url);
  } });
  const { host } = makeHost();
  const opts = { client, now };
  const mod = createSuperJLU(host, opts).notices;
  await mod.refresh();
  assert.equal(mod.search('').length, 11);
  const reopened = createSuperJLU(host, opts);
  await reopened.init();
  assert.equal(reopened.notices.search('').length, 11);
  await assert.rejects(mod.refresh({ more: true }), { status: 503 });
  outage = false;
  await mod.refresh({ more: true });
  assert.deepEqual(calls, [1, 2, 2, 2]);
  assert.equal(mod.search('第二页').length, 1);
});

test('REV2-5 OA login pages report site oa and leave the list cursor usable', async () => {
  for (const useUrl of [false, true]) {
    let first = true;
    let requestedPage = '';
    const client = fakeClient({ async request(_, url) {
      requestedPage = new URL(url).searchParams.get('startPage') ?? '';
      if (first) {
        first = false;
        return useUrl ? response('登录', OA_BASE + 'login.jsp?access=oa')
          : response('<form><input type=password></form>', url);
      }
      return response(anchors(1, '公告') + '共 1 页', url);
    } });
    const mod = createNoticesModule({ client, host: emptyHost, persist: memory(), clock: { now } });
    await assert.rejects(mod.refresh(), { site: 'oa' });
    await mod.refresh({ more: true });
    assert.equal(requestedPage, '1');
    assert.equal(mod.search('').length, 1);
  }
});

test('REV2-4/5 a login redirect on a later page preserves the successful prefix', async () => {
  const client = fakeClient({ async request(_, url) {
    return url.endsWith('=1') ? response(anchors(1, '第一页') + '共 2 页', url) : response('', OA_BASE + 'login.jsp');
  } });
  const persist = memory();
  const ctx = { client, host: emptyHost, persist, clock: { now } };
  await assert.rejects(createNoticesModule(ctx).refresh(), { site: 'oa' });
  const reopened = createNoticesModule(ctx);
  await reopened.init();
  assert.deepEqual(reopened.search('').map(item => item.title), ['第一页']);
});

test('REV2-6 stale migrated OA bodies remain visible and fetch missing attachments once', async () => {
  let fails = true;
  let calls = 0;
  const client = fakeClient({ async request(_, url) {
    calls++;
    return fails ? response('', url, 503) : response(page('oa/detail_71736581.html'), url);
  } });
  const persist = memory();
  const ctx = { client, host: emptyHost, persist, clock: { now } };
  const mod = createNoticesModule(ctx);
  const id = '71736581';
  const legacy = { id, url: 'PortalInformation!getInformation.action?id=' + id + '&channelId=179577',
    html: '<p>旧正文</p>', text: '旧正文', dv: 1, attachments: [] };
  await mod.importLegacyOa({ channels_items: { '179577': [legacy] } });
  assert.match((await mod.detail(id)).html, /旧正文/);
  assert.equal(calls, 1);
  fails = false;
  assert.ok((await mod.detail(id)).attachments.length > 0);
  const reopened = createNoticesModule(ctx);
  assert.ok((await reopened.detail(id)).attachments.length > 0);
  assert.equal(calls, 2);
});

test('REV2-8 OA details use the article identity and block non-read redirects and image paths', async () => {
  const paths: string[] = [];
  let redirect = true;
  const host = fakeHost(async req => {
    const url = new URL(req.url);
    paths.push(url.pathname);
    if (redirect) {
      redirect = false;
      return { status: 302, url: req.url, body: '', headers: [['location', '/defaultroot/changeRecord.action']] };
    }
    return { status: 200, url: req.url, headers: [],
      body: Buffer.from('<div class="content_font">正文<img src="changeRecord.action"></div>').toString('base64') };
  });
  const persist = memory();
  const mod = createNoticesModule({ client: createNetwork(host, persist).client, host, persist, clock: { now } });
  await mod.importLegacyOa({ channels_items: { '179577': [{ id: '7', url: OA_BASE + 'editRecord.action?id=7' }] } });
  await assert.rejects(mod.detail('7'), /OA.*地址/);
  assert.deepEqual(paths, ['/defaultroot/PortalInformation!getInformation.action']);
  const detail = await mod.detail('7');
  if (detail.images.length) await assert.rejects(mod.image(detail.images[0]!.id), /OA.*地址/);
  assert.deepEqual(paths, Array(2).fill('/defaultroot/PortalInformation!getInformation.action'));
});

test('REV2-9 college lists and details reject responses over 2,000,000 bytes', async () => {
  let size = 2_000_001;
  const host = fakeHost(async req => {
    const content = req.url.includes('/123.htm') ? '<div class="v_news_content">正文</div>'
      : '<li><a href="/info/1/123.htm">院系公开通知</a></li>';
    return { status: 200, url: req.url, headers: [], body: Buffer.concat([Buffer.from(content), Buffer.alloc(size - Buffer.byteLength(content), 32)]).toString('base64') };
  });
  const mod = createNoticesModule({ client: fakeClient(), host, persist: memory(), clock: { now }, noticeChannels: () => ['college:csw-xytz'] });
  await assert.rejects(mod.refresh(), /响应.*过大/);
  size--;
  await mod.refresh();
  const item = mod.search('院系公开通知')[0]!;
  assert.ok(item);
  size++;
  await assert.rejects(mod.detail(item.id), /响应.*过大/);
});

test('REV2-10 a hospital article keeps its id, body and read status after rows reorder', async () => {
  const items = ['a', 'b'].map(key => `<div class=li><a href="/news/${key}.html#top"><p class=p>文章 ${key}</p></a></div>`);
  const calls: string[] = [];
  const host = fakeHost(async req => {
    const path = new URL(req.url).pathname;
    calls.push(path);
    const content = path.startsWith('/news/') ? `<div class=text>正文 ${path}</div>` : items.join('');
    return { status: 200, url: req.url, headers: [], body: Buffer.from(content).toString('base64') };
  });
  const mod = createNoticesModule({ client: fakeClient(), host, persist: memory(), clock: { now }, noticeChannels: () => ['college:zrlyyy-tzgg'] });
  await mod.refresh();
  const a = mod.search('文章 a')[0]!;
  await mod.detail(a.id);
  mod.markRead(a.id);
  items.reverse();
  await mod.refresh();
  assert.equal(mod.search('文章 a')[0]?.id, a.id);
  assert.equal(mod.search('文章 a')[0]?.read, true);
  assert.equal(mod.search('文章 b')[0]?.read, false);
  assert.match((await mod.detail(a.id)).text, /a\.html/);
  const b = mod.search('文章 b')[0]!;
  assert.match((await mod.detail(b.id)).text, /b\.html/);
  assert.equal(calls.filter(path => path === '/news/a.html').length, 1);
});

test('REV2-12 duplicate OA pages do not hide later pages', async () => {
  const pages: number[] = [];
  const client = fakeClient({ async request(_, url) {
    const n = Number(new URL(url).searchParams.get('startPage'));
    pages.push(n);
    return response(anchors(n < 3 ? 1 : 3, '公告') + (n === 1 ? '共 3 页' : ''), url);
  } });
  const mod = createNoticesModule({ client, host: emptyHost, persist: memory(), clock: { now } });
  await mod.refresh();
  await mod.refresh({ more: true });
  assert.deepEqual(pages, [1, 2, 3]);
  assert.deepEqual(mod.search('').map(item => item.id), ['3', '1']);
});

test('REV2-10 old row-number caches keep one app entry and discard ambiguous bodies', async () => {
  const url = 'https://www.zrlyyy.com/news/a.html';
  const id = 'zrlyyy-tzgg:1';
  const cached = { id, url, title: '文章 A', source: 'college:zrlyyy-tzgg', read: true,
    dept: '', pinned: false, publishedAt: null, matched: [] };
  const { host, values } = makeHost();
  values.set(STATE_KEY, { ...blankSaved(), notices: [cached] });
  values.set('notices', {
    items: [cached], subscriptions: [], pins_verified: {}, oaChannelById: {}, nextSubscription: 1,
    details: { [id]: { html: '<p>另一篇</p>', text: '另一篇', attachments: [], images: [] } },
  });
  host.http.request = async req => {
    assert.equal(req.url, url);
    return { status: 200, url: req.url, headers: [], body: Buffer.from('<div class=text>正确正文</div>').toString('base64') };
  };
  const core = createSuperJLU(host, { client: fakeClient(), now });
  await core.init();
  assert.deepEqual(core.notices.search('').map(item => [item.id, item.read]), [[id, true]]);
  assert.equal((await core.notices.detail(id)).text, '正确正文');
  const reopened = createSuperJLU(host, { client: fakeClient(), now });
  await reopened.init();
  host.http.request = async req => {
    const content = '<div class=li><a href="/news/1.html"><p class=p>文章 B</p></a></div>' +
      '<div class=li><a href="/news/a.html#top"><p class=p>文章 A</p></a></div>';
    return { status: 200, url: req.url, headers: [], body: Buffer.from(content).toString('base64') };
  };
  await reopened.settings.set('noticeChannels', ['college:zrlyyy-tzgg']);
  await reopened.notices.refresh();
  assert.deepEqual(reopened.notices.search('文章 A').map(item => [item.id, item.read]), [[id, true]]);
  assert.deepEqual(reopened.notices.search('文章 B').map(item => [item.id, item.read]), [['zrlyyy-tzgg:https://www.zrlyyy.com/news/1.html', false]]);
  assert.equal((await reopened.notices.detail(id)).text, '正确正文');
});

test('REV2-13 reject impossible calendar dates and times in all OA date shapes', () => {
  for (const invalid of ['2026-02-31 25:90', '昨天 70:61', '11-01 23:60', '2026年2月29日', '2026-11-01 10:5']) {
    assert.equal(parseOaTime(invalid, now()), null, invalid);
  }
  assert.equal(parseOaTime('2028-02-29 23:59', now()), '2028-02-29T23:59');
});

test('REV2-14 images with empty sources do not become requests for the article', () => {
  assert.equal(cleanHtml('<img alt="未设置"><img src=" ">正文', OA_BASE), '正文');
});

test('R2-13：OA 后续页要求登录，刷新和通知同步均发布已取得的首页', async () => {
  const client = fakeClient({
    async request(_, url) {
      return new URL(url).searchParams.get('startPage') === '1'
        ? response(anchors(17, '首页通知') + '共 2 页', url)
        : response('', OA_BASE + 'login.jsp', 401);
    },
  });
  const { host } = makeHost();
  const app = createSuperJLU(host, { client, now });
  await assert.rejects(app.notices.refresh(), /登录已过期/);
  assert.deepEqual(app.notices.search('').map(item => item.title), ['首页通知']);
  const second = createSuperJLU(makeHost().host, { client, now });
  const result = await second.sync.module('notices');
  assert.equal(result.error?.code, 'session-expired');
  assert.deepEqual(second.notices.search('').map(item => item.title), ['首页通知']);
});

test('FX-R5 / R3W-1：通知同步等待学校响应时，外部订阅先进入内存并保留到落盘', async () => {
  const { host, emit } = makeCasHost();
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const client = fakeClient({ async request(_, url) {
    started.resolve();
    await release.promise;
    return response(anchors(17, '首页通知') + '共 1 页', url);
  } });
  const app = createSuperJLU(host, { client, now });
  const other = createSuperJLU({ ...host, on: makeHost().host.on }, { now });
  const syncing = app.sync.module('notices');
  await started.promise;
  try {
    await other.notices.subscribe('外部订阅');
    emit({ type: 'storeChanged', names: ['core_state'] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.get().subscriptions[0]?.keyword, '外部订阅');
  } finally { release.resolve(); }
  assert.equal((await syncing).status, 'ok');
  await other.init();
  assert.equal(other.notices.search('')[0]?.title, '首页通知');
  assert.equal(other.state.get().subscriptions[0]?.keyword, '外部订阅');
});

test('R2-18：学院通知每一跳都把同一响应上限交给宿主', async () => {
  const limits: (number | undefined)[] = [];
  const host = fakeHost(async req => {
    limits.push(req.maxBytes);
    return limits.length === 1 ? { url: req.url, status: 302, headers: [['location', '/public.htm']], body: '' }
      : { url: req.url, status: 200, headers: [], body: '' };
  });
  const mod = createNoticesModule({ client: fakeClient(), host, persist: memory(), clock: { now }, noticeChannels: () => ['college:csw-xytz'] });
  await mod.refresh();
  assert.deepEqual(limits, [2_000_000, 2_000_000]);
});

test('F-6：2 MB 深嵌套学院列表在 300 ms 内完成', () => {
  const nesting = '<ul><li>'.repeat(46);
  const closing = '</li></ul>'.repeat(46);
  const valid = '<a href="info/1/2.htm"><span>通知</span></a><span>2026-12-08</span>';
  for (const tag of ['<a href="x.htm">t</a>', '<i>t</i>']) {
    const count = Math.floor((2_000_000 - nesting.length - closing.length - Buffer.byteLength(valid)) / tag.length);
    const html = nesting + tag.repeat(count) + valid + closing;
    const at = performance.now();
    const rows = parseCollegeList(html, 'college:ccst-xytz');
    const elapsed = performance.now() - at;
    assert.deepEqual(rows.map(row => [row.title, row.publishedAt]), [['通知', '2026-12-08']]);
    assert.ok(elapsed < budget(300), '学院列表耗时 ' + elapsed.toFixed(1) + ' ms');
  }
  const anchor = '<a href="content_1.html">医院通知' + '<span>'.repeat(90);
  const page = anchor + '<b></b>'.repeat(Math.floor((2_000_000 - Buffer.byteLength(anchor)) / 7));
  const at = performance.now();
  assert.equal(parseCollegeList(page, 'college:jdey-xwdt')[0]?.title, '医院通知');
  assert.ok(performance.now() - at < budget(300));
});

test('F-6：列表日期和医院链接失配时在 50 ms 内完成', () => {
  const whitespace = ' '.repeat(10_000);
  const href = '/index.php?' + 'c=View&'.repeat(10_000) + 'a=index';
  const at = performance.now();
  assert.equal(parseCollegeList(`<li><a href="info/1/2.htm" title="通知"><b>1</b>${whitespace}x</a></li>`, 'college:ccst-xytz')[0]?.publishedAt, null);
  assert.deepEqual(parseCollegeList(`<a href="${href}">医院快讯</a>`, 'college:jdyy-kx'), []);
  assert.ok(performance.now() - at < budget(50));
});

test('R3-11：长医院通知 URL 的 MCP 列表 ID 可直接读取正文', async () => {
  const { makeHost } = await import('../app/fake.ts');
  const { createSuperJLU } = await import('../../src/index.ts');
  const { toolsFor, executeTool } = await import('../../src/mcp/tools.ts');
  const { host } = makeHost();
  const article = '/news/unumbered.html?q=' + 'x'.repeat(1100);
  host.http.request = async req => ({ status: 200, url: req.url, headers: [], body: Buffer.from(
    req.url.includes('/news/unumbered') ? '<div class=text>正文可读</div>' :
      `<div class=li><a href="${article}"><p class=p>医院通知</p></a></div>`).toString('base64') });
  const app = createSuperJLU(host);
  await app.settings.set('noticeChannels', ['college:zrlyyy-tzgg']);
  await app.notices.refresh();
  const tools = toolsFor(app);
  const list = await executeTool(tools.get('search_notices'), { keyword: '医院通知' });
  const { id } = list.structuredContent.items[0];
  assert.ok(id.length <= 100);
  const detail = await executeTool(tools.get('notice_detail'), { id });
  assert.equal(detail.structuredContent.text, '正文可读');
});

test('core-B42：首次取回正文后匹配正文独有的关键词并保存结果', async () => {
  const persist = memory();
  const ctx = { persist, host: emptyHost, clock: { now }, client: fakeClient({ async request(_, url) {
    return response(url.includes('getInformation') ? '<div class="content_font">正文独有词</div>' : anchors(5, '普通标题'), url);
  } }) };
  const module = createNoticesModule(ctx);
  const rule = await module.subscribe('正文独有词');
  await module.refresh();
  assert.deepEqual(module.search('')[0]?.matched, []);
  const detail = await module.detail('5');
  assert.equal(detail.text, '正文独有词');
  assert.deepEqual(detail.matched, [rule.id]);
  const reopened = createNoticesModule(ctx);
  await reopened.init();
  assert.deepEqual(reopened.search('')[0]?.matched, [rule.id]);
});

test('core-B41：超过 2000 条后重开，旧通知置顶时不再次命中', async () => {
  const persist = memory();
  let first = anchors(2001, '奖学金');
  const ctx = { persist, host: makeHost().host, clock: { now },
    client: fakeClient({ async request(_, url) { return response(first, url); } }) };
  await persist.set('notices', { items: [], subscriptions: [], details: {}, pins_verified: {}, oaChannelById: {},
    nextSubscription: 1, seen: { oa: Array.from({ length: 2000 }, (_, i) => String(2000 - i)) } });
  const watchers = createNoticesModule(ctx);
  await watchers.subscribe('奖学金');
  assert.deepEqual((await watchers.watch()).map(item => item.id), ['2001']);
  first = anchors(1, '[置顶] 奖学金');
  const reopened = createNoticesModule(ctx);
  assert.deepEqual(await reopened.watch(), []);
  assert.deepEqual((await reopened.matches()).map(item => item.id), ['2001']);
});

test('core-B43：同日期同栏目的通知 ID 用数值倒序，无日期放最后', async () => {
  const persist = memory();
  const source = 'college:csw-xytz';
  const items = [9, 10, 11].map(id => ({ id: 'csw-xytz:' + id, source, title: '公告', dept: '', pinned: false, read: false,
    matched: [], url: 'https://csw.jlu.edu.cn/info/1130/' + id + '.htm', publishedAt: id < 11 ? '2026-09-07' : null }));
  await persist.set('notices', { items, subscriptions: [], details: {}, pins_verified: {}, oaChannelById: {}, nextSubscription: 1 });
  const mod = createNoticesModule({ persist, host: emptyHost, clock: { now }, client: fakeClient({}) });
  await mod.init();
  assert.deepEqual(mod.search('').map(item => item.id), ['csw-xytz:10', 'csw-xytz:9', 'csw-xytz:11']);
});

test('ui-P4：OA 图片大小上限送达宿主，拒绝超过 2 MB 的正文', async () => {
  const client = fakeClient({ async request(_, url, options) {
    if (url.includes('jldxList')) return response(anchors(1, '图片'), url);
    if (url.includes('getInformation')) return response('<div class=content_font><img src="/defaultroot/upload/a.png"></div>', url);
    assert.equal((options as { maxBytes?: number }).maxBytes, 2_000_000);
    const oversized = new Uint8Array(2_000_001);
    oversized.set([137, 80, 78, 71, 13, 10, 26, 10]);
    return { ...response('', url), bytes: () => oversized };
  } });
  const mod = createNoticesModule({ persist: memory(), client, host: emptyHost, clock: { now } });
  await mod.refresh();
  const detail = await mod.detail('1');
  await assert.rejects(mod.image(detail.images[0]!.id), /图片超过/);
});

test('core-B37：列表写入阻塞期间读取通知附件，重开后列表和附件都完整', async () => {
  const persist = memory();
  let id = 1;
  const ctx = { persist, host: emptyHost, clock: { now }, client: fakeClient({ async request(_, url) {
    return response(url.includes('getInformation') ? '<div class="content_font">正文 <a href="/defaultroot/rd/download/attachdownload.jsp?res=2">材料</a></div>'
      : anchors(id, '公告' + id), url);
  } }) };
  const module = createNoticesModule(ctx);
  await module.refresh();
  id = 2;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const set = persist.set;
  let active = 0;
  persist.set = async (key, value) => {
    assert.equal(++active, 1);
    entered.resolve();
    await release.promise;
    await set(key, value);
    active--;
  };
  const refresh = module.refresh();
  await entered.promise;
  const detail = module.detail('1');
  const before = await persist.get<NoticeCache>('notices');
  assert.deepEqual(before?.items.map(item => item.id), ['1']);
  release.resolve();
  const [_, article] = await Promise.all([refresh, detail]);
  assert.equal(article.attachments[0]?.name, '材料');
  const reopened = createNoticesModule({ ...ctx, client: fakeClient({}) });
  await reopened.init();
  assert.equal(reopened.search('').length, 2);
  assert.equal((await reopened.detail('1')).attachments[0]?.name, '材料');
});

test('core-B38：跨页重复的 OA ID 只做线性次数的身份查找', async t => {
  const size = 120;
  const client = fakeClient({ async request(_, url) {
    const page = Number(new URL(url).searchParams.get('startPage'));
    return response(Array.from({ length: size }, (_, i) => anchors(10_000 + i + (page - 1) * 60, '公告')).join('') + '共 5 页', url);
  } });
  const mod = createNoticesModule({ persist: memory(), host: emptyHost, clock: { now }, client });
  const has = Map.prototype.has;
  let lookups = 0;
  t.mock.method(Map.prototype, 'has', function (this: Map<unknown, unknown>, key: unknown) {
    if (typeof key === 'string' && /^10\d{3}$/.test(key)) lookups++;
    return has.call(this, key);
  });
  await mod.refresh();
  assert.equal(mod.search('').length, 360);
  assert.ok(lookups >= size * 5 && lookups <= size * 10, `实际身份查找 ${lookups} 次`);
});

test('core-B44：学院列表和目录共享抓取地址、解析器与外链标记', async () => {
  const requests: string[] = [];
  const host = fakeHost(async req => {
    requests.push(req.url);
    return { url: req.url, status: 200, headers: [], body: '' };
  });
  const mod = createNoticesModule({ persist: memory(), host, clock: { now }, client: fakeClient({}) });
  const channels = mod.channels().filter(item => item.id !== 'oa');
  assert.equal(channels.length, collegeChannels.size);
  for (const item of channels) {
    const catalog = collegeChannels.get(item.id)!;
    assert.ok(catalog.url);
    assert.ok(['boda', 'content', 'divli', 'eyou', 'link'].includes(catalog.parser));
    const index = requests.length;
    assert.deepEqual(await mod.list({ channel: item.id, refresh: true }), []);
    if (catalog.parser === 'link') assert.equal(requests.length, index);
    else assert.equal(requests[index], upgradeSchoolUrl(new URL(catalog.url)).href);
  }
});

test('ui-P4：一篇详情同时读取五张图片时最多三个请求在途', async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let active = 0, count = 0, peak = 0;
  const client = fakeClient({ async request(_, url) {
    if (url.includes('jldxList')) return response(anchors(1, '多图'), url);
    if (url.includes('getInformation')) return response('<div class="content_font">' +
      Array.from({ length: 5 }, (_, i) => '<img src="/defaultroot/upload/' + i + '.png">').join('') + '</div>', url);
    peak = Math.max(peak, ++active);
    if (++count === 3) entered.resolve();
    await release.promise;
    active--;
    return { ...response('', url), bytes: () => Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10) };
  } });
  const mod = createNoticesModule({ persist: memory(), client, host: emptyHost, clock: { now } });
  await mod.refresh();
  const detail = await mod.detail('1');
  assert.equal(detail.images.length, 5);
  const images = Promise.all(detail.images.map(image => mod.image(image.id)));
  await entered.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count, 3);
  release.resolve();
  assert.equal((await images).length, 5);
  assert.equal(peak, 3);
});
