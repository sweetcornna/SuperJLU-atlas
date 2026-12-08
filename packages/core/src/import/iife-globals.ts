// esbuild injects these bindings into the headless IIFE. No global is overwritten.
import { base64Bytes, decodeUtf8, utf16 } from './bytes.ts';
import { decodeGb18030 } from './csv.ts';

class PortableEncoder {
  encode(value = '') {
    const bytes = [];
    for (const char of value) {
      const raw = char.codePointAt(0)!;
      const code = raw >= 0xd800 && raw <= 0xdfff ? 0xfffd : raw;
      if (code <= 0x7f) bytes.push(code);
      else if (code <= 0x7ff) bytes.push(0xc0 | code >> 6, 0x80 | (code & 63));
      else if (code <= 0xffff) bytes.push(0xe0 | code >> 12, 0x80 | (code >> 6 & 63), 0x80 | (code & 63));
      else bytes.push(0xf0 | code >> 18, 0x80 | (code >> 12 & 63), 0x80 | (code >> 6 & 63), 0x80 | (code & 63));
    }
    return Uint8Array.from(bytes);
  }
}

class PortableDecoder {
  private readonly kind: 'utf8' | 'gb' | 'utf16le' | 'utf16be';
  private readonly options: TextDecoderOptions;
  constructor(encoding = 'utf-8', options: TextDecoderOptions = {}) {
    this.options = options;
    const label = encoding.trim().toLowerCase();
    if (/^(?:utf-?8|unicode-1-1-utf-8)$/.test(label)) this.kind = 'utf8';
    else if (/^(?:gb18030|gbk|gb2312|x-gbk)$/.test(label)) this.kind = 'gb';
    else if (label === 'utf-16' || label === 'utf-16le') this.kind = 'utf16le';
    else if (label === 'utf-16be') this.kind = 'utf16be';
    else throw new RangeError('不支持的字符编码');
  }

  decode(bytes = new Uint8Array()): string {
    if (this.kind === 'utf8') return decodeUtf8(bytes, this.options.fatal, this.options.ignoreBOM);
    if (this.kind === 'gb') {
      try { return decodeGb18030(bytes); }
      catch (error) {
        if (this.options.fatal) throw error;
        return decodeUtf8(bytes);
      }
    }
    const text = utf16(bytes, this.kind === 'utf16le');
    return this.options.ignoreBOM ? text : text.replace(/^\ufeff/, '');
  }
}

export const TextEncoder = globalThis.TextEncoder ?? PortableEncoder;
export const TextDecoder = globalThis.TextDecoder ?? PortableDecoder;
export const performance = globalThis.performance ?? { now: () => Date.now() };
export const atob = globalThis.atob ?? ((value: string) => {
  const bytes = base64Bytes(value);
  let result = '';
  for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return result;
});
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export const btoa = globalThis.btoa ?? ((value: string) => {
  let result = '';
  for (let i = 0; i < value.length; i += 3) {
    const a = value.charCodeAt(i), b = value.charCodeAt(i + 1), c = value.charCodeAt(i + 2);
    if (a > 255 || b > 255 || c > 255) throw new TypeError('Base64 输入必须是字节');
    result += alphabet[a >> 2]! + alphabet[(a & 3) << 4 | b >> 4]!;
    result += i + 1 < value.length ? alphabet[(b & 15) << 2 | c >> 6]! : '=';
    result += i + 2 < value.length ? alphabet[c & 63]! : '=';
  }
  return result;
});

const scalar = (value: string) => value.replace(/[\uD800-\uDFFF]/gu, '\ufffd');
const encodeForm = (value: string) => encodeURIComponent(scalar(value))
  .replace(/[!'()~]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, '+');
function decodeForm(value: string): string {
  const bytes = [];
  const encoder = new PortableEncoder();
  for (const match of value.matchAll(/%([a-f\d]{2})|(.)/gisu)) {
    if (match[1]) bytes.push(Number.parseInt(match[1], 16));
    else bytes.push(...encoder.encode(match[2] === '+' ? ' ' : match[2]));
  }
  return decodeUtf8(Uint8Array.from(bytes), false, true);
}

class PortableSearchParams {
  private readonly items: [string, string][];
  constructor(query = '') {
    this.items = query.replace(/^\?/, '').split('&').filter(Boolean).map(pair => {
      const at = pair.indexOf('=');
      return at < 0 ? [decodeForm(pair), ''] : [decodeForm(pair.slice(0, at)), decodeForm(pair.slice(at + 1))];
    });
  }
  append(key: string, value: string) { this.items.push([String(key), String(value)]); }
  get(key: string) { return this.items.find(([name]) => name === key)?.[1] ?? null; }
  getAll(key: string) { return this.items.filter(([name]) => name === key).map(([, value]) => value); }
  *keys() { for (const [key] of this.items) yield key; }
  toString() { return this.items.map(pair => pair.map(encodeForm).join('=')).join('&'); }
}
export const URLSearchParams = globalThis.URLSearchParams ?? PortableSearchParams;

const schemePattern = /^([a-z][a-z\d+.-]*:)/i;
function escapeUrl(value: string): string {
  return scalar(value).replace(/[^\x21-\x7e]|["<>\x60]/gu, char => encodeURIComponent(char));
}
function urlPath(raw: string): string {
  const result = [''];
  const segments = raw.split('/').slice(1);
  for (const [i, part] of segments.entries()) {
    const dots = part.replace(/%2e/gi, '.');
    if (dots === '..' && result.length > 1) result.pop();
    if (dots !== '.' && dots !== '..') result.push(part);
    else if (i === segments.length - 1) result.push('');
  }
  return escapeUrl(result.join('/') || '/');
}

// Bare JavaScriptCore uses the same canonical HTTP(S) URL components as the transport.
// WebViews and the Apple CLI supply their standard URL implementation instead.
class PortableHttpURL {
  readonly protocol: string;
  readonly hostname: string;
  readonly port: string;
  readonly username: string;
  readonly password: string;
  readonly pathname: string;
  readonly search: string;
  hash: string;

  constructor(input: string, base?: string | PortableHttpURL) {
    let source = String(input).trim().replace(/[\t\r\n]/g, '');
    const delimiter = source.search(/[?#]/);
    const main = (delimiter < 0 ? source : source.slice(0, delimiter)).replace(/\\/g, '/');
    source = main + (delimiter < 0 ? '' : source.slice(delimiter));
    const previous = typeof base === 'string' ? new PortableHttpURL(base) : base;
    const scheme = schemePattern.exec(main)?.[1]?.toLowerCase();
    if (scheme && scheme !== 'http:' && scheme !== 'https:' || !scheme && !previous) throw new TypeError('无效的 HTTP URL');
    this.protocol = scheme ?? previous!.protocol;
    const absolute = scheme || main.startsWith('//');
    const spec = /^(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/.exec(source.slice(scheme?.length ?? 0))!;
    const path = spec[2]!;
    if (absolute) {
      const authority = /^(([^@]*)(?:@))?([a-z\d.-]+|\[[a-f\d:.]+\])(?::(\d*))?$/i.exec(spec[1] ?? '');
      if (!authority || Number(authority[4]) > 65535) throw new TypeError('无效的 HTTP URL');
      this.hostname = authority[3]!.toLowerCase();
      const port = authority[4] ? Number(authority[4]) : null;
      this.port = port === null || port === (this.protocol === 'https:' ? 443 : 80) ? '' : String(port);
      const [username = '', ...password] = (authority[2] ?? '').split(':');
      this.username = escapeUrl(username);
      this.password = escapeUrl(password.join(':'));
      this.pathname = urlPath(path);
    } else {
      this.hostname = previous!.hostname;
      this.port = previous!.port;
      this.username = previous!.username;
      this.password = previous!.password;
      const priorPath = previous!.pathname;
      this.pathname = !path ? priorPath : urlPath(path.startsWith('/') ? path : priorPath.slice(0, priorPath.lastIndexOf('/') + 1) + path);
    }
    this.search = escapeUrl(spec[3] ?? (!absolute && !path ? previous!.search : ''));
    this.hash = escapeUrl(spec[4] ?? '');
  }

  get host() { return this.hostname + (this.port ? ':' + this.port : ''); }
  get origin() { return this.protocol + '//' + this.host; }
  get href() {
    const credentials = this.username || this.password ? this.username + (this.password ? ':' + this.password : '') + '@' : '';
    return this.protocol + '//' + credentials + this.host + this.pathname + this.search + this.hash;
  }
  get searchParams() { return new PortableSearchParams(this.search); }
  toString() { return this.href; }
}
export const URL = globalThis.URL ?? PortableHttpURL;
