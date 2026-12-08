import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createNoticesModule } from '../../src/notices/index.ts';
import { OA_BASE, parseOaTime } from '../../src/notices/oa.ts';
import { fakeClient, fakeHost, memory, now, response } from '../network/fake.ts';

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
      if (url.includes('getInformation')) return response('<div class=content_font><img src="upload/a.png"></div>', url);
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
