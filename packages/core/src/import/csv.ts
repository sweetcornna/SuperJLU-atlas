import { badFile, utf8, base64Bytes } from './bytes.ts';
import { pairs, pairBytes, ranges } from './gb18030-data.ts';
import { inflateBounded } from './vendor/inflate.js';

let pairIndex: Uint16Array | undefined;
function gbIndex(): Uint16Array {
  const bytes = inflateBounded(base64Bytes(pairs), pairBytes);
  const index = new Uint16Array(126 * 190);
  let current = 0, delta = 0, shift = 0, position = 0;
  for (const byte of bytes) {
    delta |= (byte & 127) << shift;
    if (byte & 128) shift += 7;
    else {
      current += (delta >>> 1) ^ -(delta & 1);
      index[position++] = current;
      delta = 0;
      shift = 0;
    }
  }
  return index;
}

function fourByteCodepoint(pointer: number): number {
  let low = 0, high = ranges.length / 3 - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1, index = middle * 3;
    if (pointer < ranges[index]!) high = middle - 1;
    else if (pointer > ranges[index + 1]!) low = middle + 1;
    else return ranges[index + 2]! + pointer - ranges[index]!;
  }
  throw badFile('无法识别 CSV 字符编码');
}

function decodeGb18030(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i++]!;
    if (lead < 128) {
      text += String.fromCharCode(lead);
      continue;
    }
    const trail = bytes[i++] ?? -1;
    if (lead < 129 || lead > 254) throw badFile('无法识别 CSV 字符编码');
    if (trail >= 64 && trail <= 254 && trail !== 127) {
      pairIndex ??= gbIndex();
      text += String.fromCharCode(pairIndex[(lead - 129) * 190 + trail - (trail < 127 ? 64 : 65)]!);
    } else if (trail >= 48 && trail <= 57) {
      const third = bytes[i++] ?? -1, fourth = bytes[i++] ?? -1;
      if (third < 129 || third > 254 || fourth < 48 || fourth > 57) throw badFile('无法识别 CSV 字符编码');
      text += String.fromCodePoint(fourByteCodepoint((((lead - 129) * 10 + trail - 48) * 126 + third - 129) * 10 + fourth - 48));
    } else throw badFile('无法识别 CSV 字符编码');
  }
  return text;
}

export function decodeCsv(data: Uint8Array): string {
  try { return utf8(data); } catch { return decodeGb18030(data); }
}

export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], value = '', quoted = false, fieldStarted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') value += char;
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else quoted = false;
    } else if (char === '"' && !fieldStarted) {
      quoted = true;
      fieldStarted = true;
    } else if (char === delimiter || char === '\r' || char === '\n') {
      row.push(value);
      value = '';
      fieldStarted = false;
      if (char !== delimiter) {
        rows.push(row);
        row = [];
        if (char === '\r' && text[i + 1] === '\n') i++;
      }
    } else {
      value += char;
      fieldStarted = true;
    }
  }
  if (quoted) throw badFile('CSV 中有未闭合的引号');
  if (fieldStarted || row.length) rows.push([...row, value]);
  return rows;
}
