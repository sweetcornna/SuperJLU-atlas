import { ParseError } from '../internal.ts';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export const badFile = (message: string): ParseError => new ParseError('import', message);
export const maxUpload = 5 * 1024 * 1024;

export function base64Bytes(input: string, max = Infinity): Uint8Array {
  const source = input.replace(/\s/g, '');
  const end = source.replace(/={1,2}$/, '').length;
  const length = Math.floor(end * 3 / 4);
  if (length > max) throw badFile('成绩单不能超过 5 MB');
  if (end % 4 === 1 || source.length !== end && source.length % 4) throw badFile('文件编码无效');
  const bytes = new Uint8Array(length);
  let word = 0, bits = 0, index = 0;
  for (let i = 0; i < end; i++) {
    const value = alphabet.indexOf(source[i]!);
    if (value < 0) throw badFile('文件编码无效');
    word = (word << 6) | value;
    bits += 6;
    if (bits >= 8) bytes[index++] = word >>> (bits -= 8);
  }
  return bytes;
}

export function utf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  let text = '';
  for (let i = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191 ? 3 : 0; i < bytes.length;) {
    const lead = bytes[i++]!;
    if (lead < 128) {
      text += String.fromCharCode(lead);
      continue;
    }
    const tail = lead >= 240 && lead <= 244 ? 3 : lead >= 224 && lead <= 239 ? 2 : lead >= 194 && lead <= 223 ? 1 : 0;
    if (!tail || i + tail > bytes.length) throw badFile('文件编码无效');
    let code = lead & (127 >>> (tail + 1));
    for (let j = 0; j < tail; j++) {
      const byte = bytes[i++]!;
      if ((byte & 192) !== 128) throw badFile('文件编码无效');
      code = (code << 6) | (byte & 63);
    }
    if (code < [0, 128, 2048, 65536][tail]! || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff) throw badFile('文件编码无效');
    text += String.fromCodePoint(code);
  }
  return text;
}

export function utf16(bytes: Uint8Array, littleEndian: boolean): string {
  if (bytes.length % 2) throw badFile('UTF-16 文件编码无效');
  let text = '';
  for (let i = 0; i < bytes.length; i += 2) {
    const a = bytes[i]!, b = bytes[i + 1]!;
    text += String.fromCharCode(littleEndian ? a | b << 8 : a << 8 | b);
  }
  return text;
}

export function xmlText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return utf16(bytes.subarray(2), true);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return utf16(bytes.subarray(2), false);
  return utf8(bytes);
}
