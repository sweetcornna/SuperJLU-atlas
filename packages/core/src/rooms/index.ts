import { flatMap } from '../compat.ts';
import type { Room, RoomDay, RoomMeta, RoomQuery, SuperJLU } from '../api.ts';
import { NetworkError, ParseError } from '../internal.ts';
import type { Clock, Persist, SchoolClient } from '../internal.ts';
import { requireRoomPath, roomMetaGet } from '../net/emap-policy.ts';
import type { TransportOptions } from '../net/transport.ts';
import { asRow, fieldString, requireRows } from './emap.ts';
import type { Row } from './emap.ts';
import { roomMatches } from './search.ts';

const APP = 'kxjas';
const root = '/jwapp/sys/kxjas/';
const pageSize = 200;
import { ROOM_META_KEY } from './meta-key.ts';
export { ROOM_META_KEY } from './meta-key.ts';
const favoritesKey = 'room_favorites';
const campuses = ['前卫', '南岭', '新民', '朝阳', '南湖', '和平'].map((name, i) => ({ id: `0${i + 1}`, name }));
const campusFields = ['XXXQDM', 'XQDM', 'XXXQ', 'SZXQ'];
const buildingParentFields = ['XXXQDM', 'XQDM', 'pId', 'XXXQ'];
const buildingFields = ['JXLDM', 'JZWDM', 'LH'];
const typeFields = ['JASLXDM', 'JSLXDM', 'JASLX'];
const seatFields = ['SKZWS', 'ZWS', 'RNRS'];
const examFields = ['KSZWS', 'KSRS'];
const special = /实验|机房|计算机|语音|画室|琴房|舞蹈|研讨|录播|报告厅|会议|工作室|制图|体育|专用/;
export const ROOM_PERIODS: readonly number[] = Object.freeze(Array.from({ length: 14 }, (_, i) => i + 1));
export const ROOM_META_TTL_MS = 86_400_000;

interface Context {
  client: SchoolClient; persist: Persist; clock: Clock;
  termId?: () => string | null;
}

interface Protocol {
  fields: string[];
  search?: NonNullable<RoomMeta['fields']>;
  dicts: Record<string, string>;
  action: string;
}

interface CachedMeta {
  at: number;
  route: SchoolClient['route'];
  protocol: Protocol;
  data: RoomMeta;
}

function validMeta(value: CachedMeta | null): value is CachedMeta {
  const protocol = asRow(value?.protocol), data = asRow(value?.data);
  const names = (list: unknown, building = false) => Array.isArray(list) && list.every(item =>
    typeof item?.id === 'string' && typeof item.name === 'string' && (!building || typeof item.campusId === 'string'));
  return !!protocol && !!data && Array.isArray(protocol.fields) && protocol.fields.every(field => typeof field === 'string') &&
    typeof protocol.action === 'string' && !!asRow(protocol.dicts) && names(data.campuses) && names(data.buildings, true) && names(data.types);
}

export function parseRoomProtocol(data: unknown): Protocol {
  const search = new Map<string, string>();
  const actions: string[] = [], fields = new Set<string>(), dicts: Record<string, string> = {};
  const stack = [data];
  while (stack.length) {
    const value = stack.pop();
    if (Array.isArray(value)) {
      for (const v of value) stack.push(v);
      continue;
    }
    const obj = asRow(value);
    if (!obj) continue;
    const name = fieldString(obj, 'name');
    if (/^[A-Z][A-Z0-9_]+$/.test(name)) {
      fields.add(name);
      const label = fieldString(obj, 'caption', 'title', 'label');
      if (label) search.set(name, label);
      const url = fieldString(obj, 'dict', 'dictUrl', 'url');
      if (/code/i.test(url) && url.includes('.do')) dicts[name] = url;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.endsWith('.do') && /^(url|action|actionUrl)$/.test(k) && !/code/i.test(v)) actions.push(v);
      else if (v !== null && typeof v === 'object') stack.push(v);
    }
  }
  // Replay fixtures use the already-extracted representation.
  const flat = asRow(data);
  if (Array.isArray(flat?.fields)) for (const f of flat.fields) if (typeof f === 'string') fields.add(f);
  const flatDicts = asRow(flat?.dicts);
  if (flatDicts) for (const [k, v] of Object.entries(flatDicts)) if (typeof v === 'string') dicts[k] = v;
  if (Array.isArray(flat?.actions)) for (const a of flat.actions) if (typeof a === 'string') actions.push(a);
  const action = actions.find(a => /\/cxkxjs\.do$/.test(a))
    ?? actions.find(a => /(?:kxjscx|cxkxjas|jscx)\.do$/.test(a)) ?? 'kxjscx/cxkxjs.do';
  return { fields: [...fields], dicts, action: modulePath(action),
    search: [...fields].map(name => ({ name, label: search.get(name) ?? name })) };
}

function modulePath(path: string): string {
  const url = new URL(path, `https://iedu.jlu.edu.cn${root}modules/`);
  const target = new URL(url.href.replace(root + 'modules/modules/', root + 'modules/'));
  requireRoomPath(target);
  return target.pathname.startsWith(root) ? target.pathname.slice(root.length) : target.pathname;
}

function field(protocol: Protocol, keys: string[]) {
  return keys.find(k => protocol.fields.includes(k)) ?? keys[0]!;
}

export function roomForm(q: RoomQuery, protocol: Protocol, building: string, term: string | null): Record<string, string | number> {
  const [start, end] = q.periods;
  const out: Record<string, string | number> = {
    [field(protocol, campusFields)]: q.campusId, [field(protocol, ['KXRQ', 'RQ', 'CXRQ', 'KXSJ'])]: q.date,
    pageSize, pageNumber: 1,
  };
  const range = ['KSJC', 'QSJC', 'JSJC', 'ZZJC'].some(k => protocol.fields.includes(k));
  const list = ['JC', 'KXJC', 'JCS'].find(k => protocol.fields.includes(k));
  if (range || !list) {
    out[field(protocol, ['KSJC', 'QSJC'])] = String(start);
    out[field(protocol, ['JSJC', 'ZZJC'])] = String(end);
  }
  if (list) out[list] = ROOM_PERIODS.slice(start - 1, end).join(',');
  if (building) out[field(protocol, buildingFields)] = building;
  if (term && protocol.fields.includes('XNXQDM')) out.XNXQDM = term;
  const conditions: { name: string; value: string; linkOpt: string; builder: string }[] = [];
  function filter(name: string, value: string, builder = 'equal', suffix = '') {
    out[name + suffix] = value;
    conditions.push({ name, value, linkOpt: 'AND', builder });
  }
  if (q.roomType) filter(field(protocol, typeFields), q.roomType);
  for (const [keys, min, max] of [[seatFields, q.minSeats, q.maxSeats], [examFields, q.minExamSeats, q.maxExamSeats]] as const) {
    const name = field(protocol, keys);
    if (min) filter(name, String(min), 'moreEqual', '_MIN');
    if (max) filter(name, String(max), 'lessEqual', '_MAX');
  }
  for (const [name, value] of Object.entries(q.extra ?? {})) {
    if (!protocol.fields.includes(name) || Object.hasOwnProperty.call(out, name) || name === 'querySetting') {
      throw new ParseError('rooms.query', '未知或重复的教室筛选字段：' + name);
    }
    if (value) filter(name, value);
  }
  if (conditions.length) out.querySetting = JSON.stringify(conditions);
  return out;
}

function validDate(value: string): boolean {
  const ms = Date.parse(value);
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function validate(q: RoomQuery) {
  const [first, last] = q.periods;
  if (!validDate(q.date)) throw new ParseError('rooms.query', '请选择有效日期');
  if (!q.campusId) throw new ParseError('rooms.query', '请选择校区');
  if (!ROOM_PERIODS.includes(first) || !ROOM_PERIODS.includes(last) || last < first) {
    throw new ParseError('rooms.query', `节次应在 1–${ROOM_PERIODS[ROOM_PERIODS.length - 1]} 且起始不得晚于结束`);
  }
  for (const [min, max] of [[q.minSeats, q.maxSeats], [q.minExamSeats, q.maxExamSeats]]) {
    if ([min, max].some(value => value !== undefined && (!Number.isSafeInteger(value) || value < 0)) || min && max && min > max) {
      throw new ParseError('rooms.query', '座位数应为从小到大的非负整数');
    }
  }
}

export function parseRoom(row: Row, campus: string): Room | null {
  const name = fieldString(row, 'JASMC', 'JSMC', 'MC', 'JASDM');
  if (!name) return null;
  const building = fieldString(row, 'JXLDM_DISPLAY', 'JXLMC', 'JZWMC', 'JXLDM');
  const campusId = fieldString(row, ...campusFields) || campus;
  const id = fieldString(row, 'JASDM', 'JSDM', 'WID') || JSON.stringify([campusId, building, name]);
  const count = (keys: string[]) => {
    const text = fieldString(row, ...keys), value = Number(text);
    return text && Number.isFinite(value) ? Math.trunc(value) : null;
  };
  return { id, name, building, campusId, seats: count(seatFields), examSeats: count(examFields),
    type: fieldString(row, 'JASLXDM_DISPLAY', 'JSLXDM_DISPLAY', 'JASLXMC', 'JSLXMC', 'JASLXDM') };
}

function dictionary(rows: Row[]): { id: string; name: string; campusId: string }[] {
  return flatMap(rows, row => {
    const id = fieldString(row, 'id', 'DM', 'code');
    const name = fieldString(row, 'name', 'MC', 'text') || id;
    return id ? [{ id, name, campusId: fieldString(row, ...campusFields, 'pId', 'parentId', 'campusId') }] : [];
  });
}

export function createRoomsModule(ctx: Context) {
  let cached: CachedMeta | null = null;
  let pending: Promise<CachedMeta> | undefined;
  let stored: Promise<CachedMeta | null> | undefined;
  const days = new Map<string, { until: number; value: Promise<RoomDay[]> }>();

  async function loadMeta(): Promise<CachedMeta> {
    const { client, clock, persist } = ctx;
    const old = cached ?? await (stored ?? persist.get<CachedMeta>(ROOM_META_KEY));
    if (validMeta(old) && old.route === client.route && clock.now().getTime() - old.at < ROOM_META_TTL_MS) return old;
    const raw = await client.emap(APP, 'modules/kxjscx.do').catch((error: unknown) => {
      if (!(error instanceof NetworkError) || ![400, 404, 405, 415].includes(error.status ?? 0)) throw error;
      return client.emap(APP, roomMetaGet);
    });
    const protocol = parseRoomProtocol(raw);
    async function code(keys: string[], form?: Record<string, string>) {
      const key = keys.find(k => protocol.dicts[k]);
      if (!key) return [];
      const path = modulePath(protocol.dicts[key]!);
      let data: unknown;
      if (path.startsWith('/jwapp/code/')) {
        // The kxjas metadata request has already entered the app. Global EMAP
        // dictionaries are outside /jwapp/sys, so they use its established session.
        const origin = 'https://iedu.jlu.edu.cn';
        const options: TransportOptions = { site: 'jwxt', form: form ?? {}, idempotent: true, emapScope: 'rooms',
          headers: { Referer: origin + root + '*default/index.do', Origin: origin, 'X-Requested-With': 'XMLHttpRequest' } };
        const r = await client.request('POST', origin + path, options);
        if (r.status !== 200) throw new NetworkError('http', '教室字典请求失败', r.status);
        try { data = r.json(); } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          throw new ParseError('rooms', '教室字典返回的内容不是 JSON，请稍后再试。');
        }
      } else {
        data = await client.emap(APP, path, form);
      }
      return dictionary(requireRows(data, path).rows);
    }
    const [campusRows, allBuildings, types] = await Promise.all([code(campusFields), code(buildingFields), code(typeFields)]);
    const knownCampuses = campusRows.length ? campusRows.map(({ id, name }) => ({ id, name })) : campuses;
    const ids = new Set(knownCampuses.map(c => c.id));
    const buildings = new Map(allBuildings.map(b => [b.id, b]));
    for (const b of buildings.values()) {
      if (ids.has(b.campusId)) continue;
      b.campusId = knownCampuses.find(c => b.name.startsWith(c.name.replace(/(校区|校园)$/, '')))?.id ?? '';
    }
    for (const parent of buildingParentFields) {
      if (!buildingFields.some(key => protocol.dicts[key])) break;
      if (buildings.size && [...buildings.values()].every(b => b.campusId)) break;
      const perCampus = await Promise.all(knownCampuses.map(async c => {
        try {
          return [c.id, await code(buildingFields, { [parent]: c.id })] as const;
        } catch (error) {
          if (!(error instanceof NetworkError) || error.kind !== 'http' || error.status !== 400 && error.status !== 422) throw error;
          return [c.id, []] as const;
        }
      }));
      // A dictionary that ignored the filter returns the same buildings for several campuses.
      const owner = new Map<string, string>();
      for (const [campus, scoped] of perCampus) for (const b of scoped) {
        owner.set(b.id, owner.has(b.id) && owner.get(b.id) !== campus ? '' : campus);
        if (!buildings.has(b.id)) buildings.set(b.id, { ...b, campusId: ids.has(b.campusId) ? b.campusId : '' });
      }
      for (const b of buildings.values()) b.campusId ||= owner.get(b.id) ?? '';
    }
    const result: CachedMeta = { at: clock.now().getTime(), route: client.route, protocol,
      data: { campuses: knownCampuses, buildings: [...buildings.values()], types: types.map(({ id, name }) => ({ id, name })), fields: protocol.search } };
    await persist.set(ROOM_META_KEY, result);
    return result;
  }

  function metadata() {
    if (cached?.route === ctx.client.route && ctx.clock.now().getTime() - cached.at < ROOM_META_TTL_MS) return Promise.resolve(cached);
    if (pending) return pending;
    const task = loadMeta().then(value => {
      if (pending === task) cached = value;
      return value;
    }).finally(() => { if (pending === task) pending = undefined; });
    return pending = task;
  }

  async function list(q: RoomQuery, building: string, info: CachedMeta): Promise<Room[]> {
    const roomType = info.data.types.find(type => type.name === q.roomType || type.id === q.roomType);
    const form = roomForm({ ...q, roomType: roomType?.id ?? q.roomType }, info.protocol, building, ctx.termId?.() ?? null);
    const target = info.data.buildings.find(b => b.id === building);
    const result = new Map<string, Room>();
    const key = /\/([^/]+)\.do/.exec(info.protocol.action)?.[1] ?? 'cxkxjs';
    let total: number | null = null;
    const records = new Set<string>();
    for (let n = 1; ; n++) {
      const page = requireRows(await ctx.client.emap(APP, info.protocol.action, { ...form, pageNumber: n }), key);
      total ??= page.total;
      const before = records.size;
      if (page.invalid) throw new ParseError('rooms.query', '教室记录格式异常，无法确认查询结果');
      for (const row of page.rows) {
        const room = parseRoom(row, q.campusId);
        if (!room) throw new ParseError('rooms.query', '教室记录格式异常，无法确认查询结果');
        const recordId = fieldString(row, 'WID') || JSON.stringify([room.campusId, room.id]);
        records.add(recordId);
        const buildingId = fieldString(row, ...buildingFields);
        if (room.campusId !== q.campusId) continue;
        if (building && (buildingId ? buildingId !== building : target && !!room.building && room.building !== target.name)) continue;
        if (!roomMatches(room, q, roomType?.name ?? roomType?.id) &&
            !(room.type === roomType?.id && roomMatches(room, { ...q, roomType: undefined }))) continue;
        if (Object.entries(q.extra ?? {}).some(([name, value]) => value && row[name] != null && fieldString(row, name) !== value)) continue;
        if (q.excludeSpecial && special.test(room.type + ' ' + room.name)) continue;
        result.set(room.id, room);
      }
      if (total === null && records.size - before < page.rows.length) {
        throw new ParseError('rooms.query', '教室记录分页重复，无法确认查询结果');
      }
      if (total !== null ? records.size >= total : page.rows.length < pageSize) break;
      if (records.size === before) throw new ParseError('rooms.query', '教室记录未获取完整，无法确认查询结果');
    }
    return [...result.values()];
  }

  const module: SuperJLU['rooms'] = {
    async meta() { return (await metadata()).data; },
    async query(q) {
      validate(q);
      const info = await metadata();
      const buildings = q.buildingIds?.length ? [...new Set(q.buildingIds)] : [''];
      const batches = await Promise.all(buildings.map(id => list(q, id, info)));
      return [...new Map(flatMap(batches, batch => batch).map(room => [room.id, room])).values()];
    },
    async day(date, buildingId) {
      if (!validDate(date)) throw new ParseError('rooms.day', '请选择有效日期');
      const info = await metadata();
      const building = info.data.buildings.find(b => b.id === buildingId);
      if (!building?.campusId) throw new ParseError('rooms.day', '无法确定教学楼所在校区');
      const key = JSON.stringify([ctx.client.route, date, buildingId]);
      const now = ctx.clock.now().getTime();
      const cached = days.get(key);
      if (cached && cached.until > now) return cached.value;
      for (const [old, record] of days) if (record.until <= now) days.delete(old);
      const value = (async () => {
        const free = new Map<string, number[]>();
        // Match the v1 batch size. One-period queries preserve exact occupancy.
        for (let i = 0; i < ROOM_PERIODS.length; i += 4) {
          const batch = ROOM_PERIODS.slice(i, i + 4);
          const rows = await Promise.all(batch.map(period => list({ date, campusId: building.campusId, periods: [period, period] }, buildingId, info)));
          for (let j = 0; j < batch.length; j++) for (const room of rows[j]!) {
            const known = free.get(room.id) ?? [];
            known.push(batch[j]!);
            free.set(room.id, known);
          }
        }
        return [...free].map(([roomId, periods]) => {
          const available = new Set(periods);
          return { roomId, busy: ROOM_PERIODS.filter(n => !available.has(n)) };
        });
      })().catch(error => {
        if (days.get(key)?.value === value) days.delete(key);
        throw error;
      });
      days.set(key, { until: now + 300_000, value });
      return value;
    },
  };

  return Object.assign(module, {
    async reloadMeta() {
      cached = null;
      pending = undefined;
      days.clear();
      const reading = ctx.persist.get<CachedMeta>(ROOM_META_KEY);
      stored = reading;
      try {
        const result = await reading;
        if (stored === reading && !pending && validMeta(result)) cached = result;
      } finally { if (stored === reading) stored = undefined; }
    },
    async clearMeta() {
      try { await pending; } finally {
        cached = null;
        days.clear();
        await ctx.persist.delete(ROOM_META_KEY);
      }
    },
    async favorites() { return await ctx.persist.get<string[]>(favoritesKey) ?? []; },
    setFavorites(ids: string[]) { return ctx.persist.set(favoritesKey, [...new Set(ids)]); },
  });
}
