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
  return typeof TextDecoder === 'undefined' ? decodeUtf8(bytes, true) : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function decodeUtf8(bytes: Uint8Array, fatal = false, ignoreBOM = false): string {
  const invalid = () => {
    if (fatal) throw new TypeError('文件编码无效');
    return '\ufffd';
  };
  let text = '';
  const hasBOM = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191;
  for (let i = hasBOM && !ignoreBOM ? 3 : 0; i < bytes.length;) {
    const lead = bytes[i++]!;
    if (lead < 128) {
      text += String.fromCharCode(lead);
      continue;
    }
    const tail = lead >= 240 && lead <= 244 ? 3 : lead >= 224 && lead <= 239 ? 2 : lead >= 194 && lead <= 223 ? 1 : 0;
    let code = lead & (127 >>> (tail + 1)), read = 0;
    for (; read < tail; read++, i++) {
      const byte = bytes[i] ?? 0;
      const min = read === 0 && lead === 0xe0 ? 0xa0 : read === 0 && lead === 0xf0 ? 0x90 : 0x80;
      const max = read === 0 && lead === 0xed ? 0x9f : read === 0 && lead === 0xf4 ? 0x8f : 0xbf;
      if (byte < min || byte > max) break;
      code = (code << 6) | (byte & 63);
    }
    text += tail && read === tail ? String.fromCodePoint(code) : invalid();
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
