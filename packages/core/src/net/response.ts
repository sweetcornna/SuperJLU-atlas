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

const UTF8 = new TextDecoder();

function decoder(contentType: string | undefined): TextDecoder {
  const charset = /(?:^|;)\s*charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType ?? '')?.[1];
  if (!charset || /^utf-?8$/i.test(charset)) return UTF8;
  try {
    return new TextDecoder(charset);
  } catch (error) {
    if (error instanceof RangeError) return UTF8;
    throw error;
  }
}

export function responseHead(body: string, contentType: string): string {
  if (contentType && !/^\s*(?:text\/html|application\/xhtml(?:\+xml)?)\s*(?:;|$)/i.test(contentType)) return '';
  // Base64 groups encode three bytes each. Decode only the groups spanning the prefix.
  return decoder(contentType).decode(decodeBase64(body.slice(0, 10924)).subarray(0, 8192));
}

export function decodeResponse(raw: HttpResponse, url: string): Response {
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
  const text = () => rendered ??= decoder(headers.get('content-type')?.[0]).decode(bytes());
  return {
    status: raw.status, url, headers, timing: raw.timing,
    bytes, text,
    json<T>() { return JSON.parse(text()) as T; },
  };
}
