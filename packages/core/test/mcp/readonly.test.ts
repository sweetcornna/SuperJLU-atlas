import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import { createSuperJLU } from '../../src/app.ts';
import { requireRoomPath } from '../../src/net/emap-policy.ts';
import { makeHost } from '../app/fake.ts';

test('R5P-10 / R5L-5：读档故障恢复后，同一个 MCP 实例重新读档且零写入', async () => {
  const { makeCasHost } = await import('../app/fake.ts');
  const { request } = await import('./protocol-fixture.ts');
  const { host, record, attempts } = makeCasHost();
  const read = host.store.getVersioned!;
  let reads = 0, prefsWrites = 0;
  host.store.getVersioned = async name => {
    if (name === 'core_state' && ++reads === 1) throw { code: 'crypto', message: 'fixture secret' };
    return read(name);
  };
  host.prefs.set = async () => { prefsWrites++; };
  const app = createSuperJLU(host);
  const query = () => app.mcp.handle(request('tools/call', { name: 'courses_today', arguments: {} }));
  const first = await query() as { error?: { code: number; message: string } };
  assert.equal(first.error?.code, -32603);
  assert.match(first.error?.message ?? '', /钥匙串或本地存储暂不可用，请稍后重试/);
  const second = await query() as { result?: { structuredContent?: { items: unknown[] } } };
  assert.deepEqual(second.result?.structuredContent?.items, []);
  assert.ok(reads > 1);
  assert.deepEqual([record.writes, prefsWrites, attempts.length, record.widgets.length, record.notifications.length], [0, 0, 0, 0, 0]);
});

test('R2-4：MCP 校区工具只访问已知的只读教室入口与字典', async () => {
  const { host } = makeHost();
  const paths: string[] = [];
  const metadata = '/jwapp/sys/kxjas/modules/kxjscx.do';
  const dictionary = '/jwapp/code/83a986fc-e677-400e-99a4-c7bb39c2ca35.do';
  host.http.request = async req => {
    const path = new URL(req.url).pathname;
    paths.push(req.method + ' ' + path);
    const data = path === metadata ? { dicts: { XXXQDM: dictionary } } :
      path === dictionary ? { rows: [{ id: '01', name: '前卫' }] } : {};
    return { url: req.url, status: 200, headers: [['content-type', 'application/json'], ['set-cookie', '_WEU=fixture; Path=/']],
      body: Buffer.from(JSON.stringify(data)).toString('base64') };
  };
  const app = createSuperJLU(host);
  const rpc = (id: number, method: string, params: object) => app.mcp.handle({ jsonrpc: '2.0', id, method, params });
  await rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
  await app.mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const call = await rpc(2, 'tools/call', { name: 'list_campuses', arguments: {} }) as { result: { structuredContent: { items: unknown[] } } };
  assert.deepEqual(call.result.structuredContent.items, [{ id: '01', name: '前卫' }]);
  assert.deepEqual(paths, ['GET /jwapp/sys/kxjas/*default/index.do', 'POST ' + metadata, 'POST ' + dictionary]);
});

test('R2-4：读取路径匹配完整端点，拒绝未知命名空间和额外参数', () => {
  const origin = 'https://iedu.jlu.edu.cn';
  const read = '/jwapp/sys/kxjas/modules/kxjscx/cxkxjs.do';
  assert.doesNotThrow(() => requireRoomPath(new URL(read, origin)));
  fc.assert(fc.property(fc.string(), value => {
    assert.throws(() => requireRoomPath(new URL('/fixtures/' + encodeURIComponent('test-' + value), origin)));
    assert.throws(() => requireRoomPath(new URL(read + '?value=' + encodeURIComponent(value), origin)));
  }), { seed: 20261208, numRuns: 200 });
});

test('R4-4：写入即失败的宿主运行全部 MCP 工具，含联网续期', async () => {
  const { readFileSync } = await import('node:fs');
  const { createFixtureServer } = await import('../net/flow-fixtures.ts');
  const { makeCasHost, makeSchool } = await import('../app/fake.ts');
  const { request } = await import('./protocol-fixture.ts');
  const { host, values } = makeCasHost();
  const fake = createFixtureServer(), school = makeSchool();
  fake.requireSecondFactor = false;
  Object.assign(host, { http: fake.host.http, image: fake.host.image });
  school.responses.cxxsscfa = [{ XH: 'student', PYFADM: 'P', CZSJ: 'T1' }];
  school.responses.cxscfakzkc = [{ KCH: 'plan', KCM: '方案课', XF: 3 }];
  school.responses.kzcx = [];
  const now = () => new Date('2026-09-06T23:30:00Z');
  const seed = createSuperJLU(host, { now, client: school.client });
  assert.equal((await seed.auth.start('student', 'good', true)).step, 'success');
  for (const key of ['schedule', 'calendar', 'grades', 'exams', 'officialGpa', 'plan'] as const) {
    assert.equal((await seed.sync.module(key)).status, 'ok');
  }
  await seed.widgets.publish();
  const stored = structuredClone(values.get('core_state')) as import('../../src/state.ts').StateArchive;
  stored.active.notices = [{ id: '9', source: 'oa', title: '通知', dept: '教务', url:
    'https://oa.jlu.edu.cn/defaultroot/PortalInformation!getInformation.action?id=9&channelId=179577',
    publishedAt: null, pinned: false, read: false, matched: [] }];
  stored.active.migration = { at: now().toISOString(), complete: false, imported: [], skipped: [], issues: [] };
  values.set('core_state', stored);
  fake.invalidateJwxt();

  const writes: string[] = [];
  const forbidden = (operation: string) => () => {
    writes.push(operation);
    throw new Error(operation + ' 在 MCP 中禁止调用');
  };
  Object.assign(host.store, { set: forbidden('store.set'), delete: forbidden('store.delete'), compareAndSet: forbidden('store.compareAndSet') });
  Object.assign(host, { on: forbidden('on'), legacy: { list: forbidden('legacy.list'), read: forbidden('legacy.read') } });
  host.prefs.set = forbidden('prefs.set');
  host.notify.schedule = forbidden('notify.schedule');
  host.notify.show = forbidden('notify.show');
  host.notify.permission = forbidden('notify.permission');
  host.widget.publish = forbidden('widget.publish');
  host.ui.ready = forbidden('ui.ready');
  host.ui.setChrome = forbidden('ui.setChrome');
  host.file.save = forbidden('file.save');
  host.clipboard.write = forbidden('clipboard.write');
  host.open.url = forbidden('open.url');
  let bodyRequests = 0, roomRequests = 0;
  const schoolRequest = host.http.request;
  host.http.request = async req => {
    const url = new URL(req.url);
    const cookie = req.headers.find(([key]) => key.toLowerCase() === 'cookie')?.[1] ?? '';
    let body: string;
    if (url.hostname === 'oa.jlu.edu.cn') {
      if (url.pathname.includes('getInformation')) {
        bodyRequests++;
        body = '<div class="content_font"><p>内存正文</p></div>';
      } else if (url.searchParams.get('startPage') === '1') {
        body = '<a class="font14" href="getInformation.action?id=17">内存通知</a>';
      } else body = '';
    } else if (url.hostname === 'ccst.jlu.edu.cn') {
      body = readFileSync(new URL('../../../../tests/fixtures/college/ccst_xytz.html', import.meta.url), 'utf8');
    } else if (url.pathname.includes('/kxjas/modules/') && cookie.includes('JSESSIONID=edu-1')) {
      if (url.pathname.endsWith('/kxjscx.do')) {
        roomRequests++;
        body = '{"dicts":{"JXLDM":"modules/code/jxl.do","JASLXDM":"modules/code/jaslx.do"},"fields":["SFKT"]}';
      } else if (url.pathname.endsWith('/jxl.do')) body = '{"rows":[{"id":"B1","name":"某楼","XXXQDM":"01"}]}';
      else if (url.pathname.endsWith('/jaslx.do')) body = '{"rows":[{"id":"01","name":"普通"}]}';
      else body = '{"rows":[{"JASDM":"A","JASMC":"教室一","SFKT":"1"}]}';
    } else return schoolRequest(req);
    return { status: 200, url: req.url, headers: [['content-type', 'text/html; charset=utf-8']],
      body: Buffer.from(body).toString('base64') };
  };

  const app = createSuperJLU(host, { now });
  async function call(name: string, args = {}) {
    const response = await app.mcp.handle(request('tools/call', { name, arguments: args })) as { error?: unknown; result?: any };
    assert.ok(response.result?.structuredContent, JSON.stringify([name, response]));
    return response.result.structuredContent;
  }
  const overrides = {
    courses_on_day: { date: '2026-09-07' }, compute_gpa_with_scheme: { scheme: 'comprehensive' },
    list_buildings: { campus: '01' }, free_rooms: { campus: '01', date: '2026-09-07', extra: { SFKT: '1' } },
    notice_detail: { id: '9' }, oa_notices: { refresh: true }, college_notices: { college: 'college:ccst-xytz', refresh: true },
  };
  let cursor: string | undefined;
  let tools = 0;
  do {
    const listed = await app.mcp.handle(request('tools/list', { cursor })) as { result: { tools: { name: keyof typeof overrides }[]; nextCursor?: string } };
    for (const { name } of listed.result.tools) { await call(name, overrides[name]); tools++; }
    cursor = listed.result.nextCursor;
  } while (cursor);
  assert.equal(tools, 26);
  assert.match((await call('notice_detail', overrides.notice_detail)).text, /内存正文/);
  assert.ok((await call('search_notices', { keyword: '内存通知' })).items.length);
  assert.equal((await call('free_rooms', overrides.free_rooms)).items[0]?.name, '教室一');
  assert.deepEqual([roomRequests, bodyRequests, fake.exchanges], [1, 1, 1]);
  assert.deepEqual(values.get('core_state'), stored);
  assert.deepEqual(writes, []);
});

test('R4-15：MCP 扩展筛选拒绝超长值或控制字符，合法值仍发出查询', async () => {
  const { request } = await import('./protocol-fixture.ts');
  const { makeSchool } = await import('../app/fake.ts');
  const { client } = makeSchool(), { host } = makeHost();
  let requests = 0;
  client.emap = async <T>(_app, path, form) => {
    if (path === 'modules/kxjscx.do') return { fields: ['SFKT'] } as T;
    requests++;
    return { rows: [{ JASDM: 'A', JASMC: '教室一', SFKT: form?.SFKT }] } as T;
  };
  const app = createSuperJLU(host, { client });
  const call = async (value: string) => (await app.mcp.handle(request('tools/call', { name: 'free_rooms',
    arguments: { campus: '01', date: '2026-09-07', extra: { SFKT: value } } })) as { result: { isError?: boolean } }).result;
  assert.equal((await call('x'.repeat(100_000))).isError, true);
  assert.equal((await call('ab\u0001')).isError, true);
  assert.equal(requests, 0);
  assert.equal((await call('1')).isError, undefined);
  assert.equal(requests, 1);
});
