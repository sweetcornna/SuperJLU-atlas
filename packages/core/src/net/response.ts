import type { HttpResponse } from '../host.ts';
import type { Response } from '../internal.ts';
import { NetworkError } from '../internal.ts';

export function enforceBodyLimit(raw: HttpResponse, maxBytes: number): void {
  // HostBridge transports standard base64, including padding for a partial final group.
  const tail = raw.body.endsWith('==') ? 2 : Number(raw.body.endsWith('='));
  if (Math.floor(raw.body.length * 3 / 4) - tail > maxBytes) {
    throw new NetworkError('http', '服务器响应体过大', raw.status);
  }
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export function decodeBase64(input: string): Uint8Array {
  const binary = atob(input);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

let utf8: TextDecoder | undefined;
const defaultDecoder = () => utf8 ??= new TextDecoder();
type Decode = (bytes: Uint8Array) => string;
const gb = /^(?:gb18030|gbk|gb2312|x-gbk)$/i;
const charsetOf = (contentType?: string) => /(?:^|;)\s*charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType ?? '')?.[1];

export async function portableGbDecoder(charset: string): Promise<Decode> {
  try { const native = new TextDecoder(charset); return bytes => native.decode(bytes); }
  catch (error) { if (!(error instanceof RangeError)) throw error; }
  const { decodeGb18030 } = await import('../import/csv.ts');
  return bytes => {
    try { return decodeGb18030(bytes); }
    catch { return defaultDecoder().decode(bytes); }
  };
}

export function responseFallback(type?: string): Promise<Decode> | undefined {
  const charset = charsetOf(type);
  return charset && gb.test(charset) ? portableGbDecoder(charset) : undefined;
}

function decoder(contentType: string | undefined): TextDecoder {
  const charset = charsetOf(contentType);
  if (!charset || /^utf-?8$/i.test(charset)) return defaultDecoder();
  try {
    return new TextDecoder(charset);
  } catch (error) {
    if (error instanceof RangeError) return defaultDecoder();
    throw error;
  }
}

export function responseHead(body: string, contentType: string, decode?: Decode): string {
  // Base64 groups encode three bytes each. Decode only the groups spanning the prefix.
  const limit = 8192;
  const prefix = body.slice(0, Math.ceil(limit / 3) * 4);
  const bytes = decodeBase64(prefix).subarray(0, limit);
  return decode ? decode(bytes) : decoder(contentType).decode(bytes);
}

export function decodeResponse(raw: HttpResponse, url: string, decode?: Decode): Response {
  const headers = new Map<string, string[]>();
  for (const [name, value] of raw.headers) {
    const lower = name.toLowerCase();
    const previous = headers.get(lower);
    if (previous) previous.push(value);
    else headers.set(lower, [value]);
  }
  let decoded: Uint8Array | undefined;
  let rendered: string | undefined;
  const bytes = () => decoded ??= decodeBase64(raw.body);
  const text = () => rendered ??= decode?.(bytes()) ?? decoder(headers.get('content-type')?.[0]).decode(bytes());
  return {
    status: raw.status, url, headers, timing: raw.timing,
    bytes, text,
    json<T>() { return JSON.parse(text()) as T; },
  };
}
