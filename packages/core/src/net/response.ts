import type { HttpResponse } from '../host.ts';
import type { Response } from '../internal.ts';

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
