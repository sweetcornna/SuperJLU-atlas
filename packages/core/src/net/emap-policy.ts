import { ParseError } from '../internal.ts';

const origin = 'https://iedu.jlu.edu.cn';
const roomRoot = '/jwapp/sys/kxjas/modules/';
const roomActions = new Set([
  'kxjscx.do', 'kxjscx/cxkxjs.do', 'kxjscx/kxjscx.do', 'kxjscx/cxkxjas.do',
  'kxjscx/cxkxjscx.do', 'kxjscx/jscx.do', 'kxjas/cxkxjas.do', 'kxjas/kxjas.do',
  'code/xq.do', 'code/jxl.do', 'code/jaslx.do',
]);
const dictionary = /^\/jwapp\/code\/(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|5c3a6b1e-0f1d-4a7e-9b8e-jaslx000001)\.do$/i;
export const academicRecalculate = Symbol('academic.recalculate');
export const roomMetaGet = roomRoot + 'kxjscx.do?*json=1';
export type EmapScope = 'rooms' | 'rooms-meta' | 'rooms-entry' | typeof academicRecalculate;
const roomEntries = new Set(['/jwapp/sys/kxjas/*default/index.do', '/jwapp/sys/emaphome/portal/index.do']);

export function requireRoomPath(url: URL): void {
  if (url.origin !== origin || url.username || url.password || url.search || url.hash ||
      !(url.pathname.startsWith(roomRoot) && roomActions.has(url.pathname.slice(roomRoot.length)) || dictionary.test(url.pathname))) {
    throw new ParseError('rooms', '教务返回了未知的教室接口');
  }
}

export function requireEmapPermission(method: string, url: URL, scope?: EmapScope): void {
  if (scope === 'rooms') {
    if (method !== 'POST') throw new ParseError('rooms', '教室查询跳转到不支持的接口');
    requireRoomPath(url);
  }
  if (scope === 'rooms-meta' && (method !== 'GET' || url.href !== origin + roomMetaGet)) {
    throw new ParseError('rooms', '教室元数据跳转到不支持的接口');
  }
  if (scope === 'rooms-entry' && (method !== 'GET' || url.origin !== origin || !roomEntries.has(url.pathname)
      || url.username || url.password || url.search || url.hash)) {
    throw new ParseError('rooms', '教室入口跳转到不支持的地址');
  }
  if (url.hostname !== 'iedu.jlu.edu.cn') return;
  const path = decodeURIComponent(url.pathname).toLowerCase();
  if (/\/bysc\.do(?:[;/]|$)/.test(path) &&
      !(scope === academicRecalculate && method === 'POST' && url.origin === origin && path === '/jwapp/sys/xywccx/modules/xywccx/bysc.do' && !url.search)) {
    throw new ParseError('academic', '请通过学业模块确认重算请求');
  }
}
