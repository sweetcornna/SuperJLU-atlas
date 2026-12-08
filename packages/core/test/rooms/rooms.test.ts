import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRoomsModule, ROOM_PERIODS, ROOM_META_TTL_MS } from '../../src/rooms/index.ts';
import { NetworkError, ParseError } from '../../src/internal.ts';
import { fakeClient, memory, now, response } from '../network/fake.ts';

const fixture = (name: string) => JSON.parse(readFileSync(new URL('../../../../tests/fixtures/replay/' + name, import.meta.url), 'utf8'));
const rawMeta = fixture('rooms_meta.json');
const rawRows: Record<string, unknown>[] = fixture('rooms_rows.json');
function setup() {
  let time = now().getTime();
  let metadata = 0;
  const forms: Record<string, string | number>[] = [];
  const client = fakeClient({
    async emap<T>(app: string, path: string, form: Record<string, string | number> = {}) {
      assert.equal(app, 'kxjas');
      let reply: unknown;
      if (path === 'modules/kxjscx.do') { metadata++; reply = rawMeta; }
      else if (path === 'modules/code/xq.do') reply = [{ id: '01', name: '某校区' }];
      else if (path === 'modules/code/jxl.do') reply = [{ id: 'B1', name: '某楼', XXXQDM: '01' }];
      else if (path === 'modules/code/jaslx.do') reply = [{ id: '01', name: '多媒体' }];
      else {
        assert.equal(path, 'modules/kxjscx/cxkxjs.do');
        forms.push(form);
        const rows = String(form.KSJC) === '13' && String(form.JSJC) === '13' ? rawRows.slice(1) : rawRows;
        const size = Number(form.pageSize);
        const start = (Number(form.pageNumber) - 1) * size;
        reply = { datas: { cxkxjs: { rows: rows.slice(start, start + size), totalSize: rows.length } } };
      }
      return reply as T;
    },
  });
  const ctx = { client, persist: memory(), clock: { now: () => new Date(time) } };
  return { ctx, mod: createRoomsModule(ctx), forms, count: () => metadata, advance: (n: number) => { time += n; } };
}

test('ui-B15：并发读取共享请求，到期重取，清除后立即重取', async () => {
  const { mod, count, advance } = setup();
  const [a, b] = await Promise.all([mod.meta(), mod.meta()]);
  assert.deepEqual(a, b);
  assert.deepEqual(a.buildings, [{ id: 'B1', name: '某楼', campusId: '01' }]);
  assert.equal(count(), 1);
  advance(ROOM_META_TTL_MS + 1);
  await mod.meta();
  assert.equal(count(), 2);
  await mod.clearMeta();
  await mod.meta();
  assert.equal(count(), 3);
});

test('ui-B16：第 13、14 节可查询，全天用同一范围；翻页完整', async () => {
  const { mod, forms } = setup();
  const rows = await mod.query({ date: '2026-10-20', campusId: '01', periods: [13, 14], buildingIds: ['B1'] });
  assert.equal(rows.length, rawRows.length);
  assert.ok(forms.length > 1);
  assert.deepEqual([forms[0]?.KSJC, forms[0]?.JSJC], ['13', '14']);
  assert.ok(forms.every(f => !('ZC' in f) && !('XQ' in f)));
  const day = await mod.day('2026-10-20', 'B1');
  assert.deepEqual(day.find(r => r.roomId === 'R000')?.busy, [13]);
  assert.ok(forms.some(f => String(f.KSJC) === String(ROOM_PERIODS.at(-1))));
});

test('ui-B3：超过 2048 字符的收藏可持久化和重新读取', async () => {
  const { mod, ctx } = setup();
  const favorites = Array.from({ length: 180 }, (_, i) => '前卫校区敬信教学楼第' + i + '教室');
  assert.ok(JSON.stringify(favorites).length > 2048);
  await mod.setFavorites(favorites);
  assert.deepEqual(await createRoomsModule(ctx).favorites(), favorites);
});

test('全天查询分页未完成时不把缺失房间判成占用', async () => {
  const { ctx } = setup();
  const emap = ctx.client.emap;
  ctx.client.emap = async <T>(app: string, path: string, form: Record<string, string | number> = {}) => {
    if (!path.endsWith('/cxkxjs.do')) return emap<T>(app, path, form);
    return { datas: { cxkxjs: { rows: form.pageNumber === 1 ? rawRows.slice(0, 100) : [], totalSize: 200 } } } as T;
  };
  await assert.rejects(createRoomsModule(ctx).day('2026-10-20', 'B1'), /未获取完整/);
});

test('教室全局字典沿用 kxjas 会话，走 /jwapp/code 而非应用模块', async () => {
  const { ctx } = setup();
  const original = ctx.client.emap;
  ctx.client.emap = async <T>(app: string, path: string, form?: Record<string, string | number>) => {
    if (path !== 'modules/kxjscx.do') return original<T>(app, path, form);
    return { ...rawMeta, dicts: { ...rawMeta.dicts, JXLDM: '/jwapp/code/82101c45-a7d3-414d-988b-24744db9f5ea.do' } } as T;
  };
  ctx.client.request = async (method, url, options) => {
    assert.equal(method, 'POST');
    assert.equal(url, 'https://iedu.jlu.edu.cn/jwapp/code/82101c45-a7d3-414d-988b-24744db9f5ea.do');
    assert.equal(options?.headers?.Referer, 'https://iedu.jlu.edu.cn/jwapp/sys/kxjas/*default/index.do');
    return response('[{"id":"B1","name":"某楼","XXXQDM":"01"}]', url);
  };
  assert.deepEqual((await createRoomsModule(ctx).meta()).buildings, [{ id: 'B1', name: '某楼', campusId: '01' }]);
});

test('F-7：全局教室字典 200 HTML 映射为中文解析错误', async () => {
  const client = fakeClient({
    async emap<T>() { return { dicts: { XXXQDM: '/jwapp/code/0c5f3a2e-1b2c-4d3e-8f90-123456789abc.do' } } as T; },
    async request(_method, url) { return response('<html>maintenance</html>', url); },
  });
  const rooms = createRoomsModule({ client, persist: memory(), clock: { now } });
  await assert.rejects(rooms.meta(), error =>
    error instanceof ParseError && error.where === 'rooms' && /教室字典.*不是 JSON/.test(error.message));
});

test('REV2-1 malformed rows abort a day instead of marking a room occupied', async () => {
  const { ctx } = setup();
  const emap = ctx.client.emap;
  ctx.client.emap = async <T>(app: string, path: string, form: Record<string, string | number> = {}) => {
    if (!path.endsWith('/cxkxjs.do')) return emap<T>(app, path, form);
    const rows = String(form.KSJC) === '1' ? [{}] : [rawRows[0]];
    return { rows, totalSize: 1 } as T;
  };
  await assert.rejects(createRoomsModule(ctx).day('2026-10-20', 'B1'), /教室记录.*无法/);
});

test('REV2-1 partially overlapping pages require all distinct records before completing', async () => {
  const { ctx } = setup();
  const emap = ctx.client.emap;
  const rows = rawRows.slice(0, 205);
  ctx.client.emap = async <T>(app: string, path: string, form: Record<string, string | number> = {}) => {
    if (!path.endsWith('/cxkxjs.do')) return emap<T>(app, path, form);
    const pages = [rows.slice(0, 200), rows.slice(198, 203), rows.slice(202)];
    return { rows: pages[Number(form.pageNumber) - 1] ?? [], totalSize: rows.length } as T;
  };
  const day = await createRoomsModule(ctx).day('2026-10-20', 'B1');
  assert.equal(day.length, 205);
  assert.ok(day.every(room => room.busy.length === 0));
});

test('REV2-7 building dictionaries can require pId rather than the room query campus field', async () => {
  const { ctx } = setup();
  const emap = ctx.client.emap;
  ctx.client.emap = async <T>(app: string, path: string, form: Record<string, string | number> = {}) => {
    if (path === 'modules/code/xq.do') return [{ id: '01', name: '甲校区' }, { id: '02', name: '乙校区' }] as T;
    if (path === 'modules/code/jxl.do') {
      if (form.XXXQDM) throw new NetworkError('http', '不支持此父级参数', 400);
      return [{ id: 'B1', name: '某楼' }, { id: 'B2', name: '另一栋楼' }]
        .filter((_, index) => !form.pId || form.pId === '0' + (index + 1)) as T;
    }
    return emap<T>(app, path, form);
  };
  const mod = createRoomsModule(ctx);
  assert.deepEqual((await mod.meta()).buildings.map(b => [b.id, b.campusId]), [['B1', '01'], ['B2', '02']]);
  assert.ok((await mod.day('2026-10-20', 'B1')).length > 0);
});

test('R3-16：POST 不受支持时实际发送元数据 GET ?*json=1', async () => {
  const { createSuperJLU } = await import('../../src/index.ts');
  const { makeHost } = await import('../app/fake.ts');
  const { host } = makeHost();
  const seen: string[] = [];
  host.http.request = async req => {
    const url = new URL(req.url);
    const meta = url.pathname.endsWith('/modules/kxjscx.do');
    if (meta) seen.push(req.method + ' ' + url.search);
    const getMeta = meta && req.method === 'GET' && url.search === '?*json=1';
    return { status: meta ? getMeta ? 200 : 405 : 200, url: req.url,
      headers: [['set-cookie', '_WEU=fixture; Path=/']], body: getMeta ? btoa(JSON.stringify({ fields: ['KSZWS'] })) : '' };
  };
  const app = createSuperJLU(host);
  assert.equal((await app.rooms.meta()).campuses[0]?.id, '01');
  assert.deepEqual(seen, ['POST ', 'GET ?*json=1']);
});

test('R3-17：考试座位和元数据自定义字段用于表单与筛选', async () => {
  const { ctx } = setup();
  const emap = ctx.client.emap;
  ctx.client.emap = async <T>(app, path, form) => {
    if (!path.endsWith('/cxkxjs.do')) return emap<T>(app, path, form);
    assert.deepEqual([form.KSZWS_MIN, form.SFKT], ['80', '1']);
    return { rows: [
      { JASDM: 'a', JASMC: 'A', KSRS: '90', SFKT: '1' },
      { JASDM: 'b', JASMC: 'B', KSZWS: '40', SFKT: '1' },
      { JASDM: 'c', JASMC: 'C', KSZWS: '100', SFKT: '0' },
    ] } as T;
  };
  const rooms = createRoomsModule(ctx);
  const found = await rooms.query({ date: '2026-09-07', campusId: '01', periods: [1, 2], minExamSeats: 80, extra: { SFKT: '1' } });
  assert.deepEqual(found.map(room => [room.id, room.examSeats]), [['a', 90]]);
});

test('R3-10：多周范围解析展开、去重并排序', async () => {
  const { default: fc } = await import('fast-check');
  const { roomWeeks } = await import('../../src/rooms/search.ts');
  fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 1, max: 53 }), fc.integer({ min: 1, max: 53 })),
    { minLength: 1, maxLength: 12 }), pairs => {
    const ranges = pairs.map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as const);
    const input = ranges.map(([a, b]) => `${a}-${b}`).join(',');
    assert.deepEqual(roomWeeks(input), Array.from({ length: 53 }, (_, i) => i + 1)
      .filter(week => ranges.some(([a, b]) => week >= a && week <= b)));
  }));
});

test('ui-B15：未过期但不完整的元数据要重新取得', async () => {
  const { mod, ctx, count } = setup();
  await ctx.persist.set('rooms_meta', { route: 'direct', at: +ctx.clock.now() });
  assert.deepEqual((await mod.meta()).buildings, [{ id: 'B1', name: '某楼', campusId: '01' }]);
  assert.equal(count(), 1);
});

test('core-B29：第 1 页 200 条、第 2 页 1 条，后续页仍按 200 条请求', async () => {
  const { ctx, mod } = setup();
  const emap = ctx.client.emap;
  const forms: Record<string, string | number>[] = [];
  ctx.client.emap = async <T>(app: string, path: string, form: Record<string, string | number> = {}) => {
    if (!path.endsWith('/cxkxjs.do')) return emap<T>(app, path, form);
    forms.push(form);
    const offset = (Number(form.pageNumber) - 1) * 200;
    const rows = Array.from({ length: offset ? 1 : 200 }, (_, i) => ({ JASDM: 'r' + (offset + i), JASMC: '教室' + (offset + i) }));
    return { datas: { cxkxjs: { rows, totalSize: 201 } } } as T;
  };
  const rows = await mod.query({ date: '2026-10-20', campusId: '01', periods: [3, 4] });
  assert.equal(rows.length, 201);
  assert.deepEqual(forms.map(form => [Number(form.pageNumber), Number(form.pageSize)]), [[1, 200], [2, 200]]);
});
