import { badFile, utf8 } from './bytes.ts';
import { inflateBounded } from './vendor/inflate.js';

interface Entry { offset: number; packed: number; size: number; method: number; crc: number }
const maxExpanded = 32 * 1024 * 1024;
let crcTable: Uint32Array | undefined;
function crc32(data: Uint8Array): number {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value;
  });
  let crc = -1;
  for (const value of data) crc = (crc >>> 8) ^ crcTable[(crc ^ value) & 255]!;
  return (crc ^ -1) >>> 0;
}

export function openZip(data: Uint8Array) {
  const invalid = () => badFile('XLSX 压缩包已损坏或格式不受支持');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  let end = data.length - 22;
  for (; end >= Math.max(0, data.length - 65557); end--) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === data.length) break;
  }
  if (end < Math.max(0, data.length - 65557) || u16(end + 4) || u16(end + 6)) throw invalid();
  const count = u16(end + 10);
  const central = u32(end + 16), directoryEnd = central + u32(end + 12);
  if (u16(end + 8) !== count || directoryEnd > end) throw invalid();
  const entries = new Map<string, Entry>();
  let pos = central;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > directoryEnd || u32(pos) !== 0x02014b50) throw invalid();
    const flags = u16(pos + 8), method = u16(pos + 10), crc = u32(pos + 16);
    const packed = u32(pos + 20), size = u32(pos + 24), nameLength = u16(pos + 28), offset = u32(pos + 42);
    const nameEnd = pos + 46 + nameLength, next = nameEnd + u16(pos + 30) + u16(pos + 32);
    if (flags & 1 || next > directoryEnd || offset + 30 > central || u16(pos + 34)) throw invalid();
    const name = utf8(data.subarray(pos + 46, nameEnd));
    if (entries.has(name)) throw invalid();
    entries.set(name, { offset, packed, size, method, crc });
    pos = next;
  }
  let expanded = 0;
  function chargeRecords() {
    // Charge each materialized XML record to the same budget as the expanded bytes.
    if ((expanded += 32) > maxExpanded) throw badFile('XLSX 解析内容过大');
  }
  return {
    chargeRecords,
    read(name: string): Uint8Array | null {
      const entry = entries.get(name);
      if (!entry) return null;
      const { offset, packed, size, method, crc } = entry;
      if ((expanded += size) > maxExpanded) throw badFile('XLSX 解压后的内容过大');
      if (u32(offset) !== 0x04034b50 || u16(offset + 8) !== method) throw invalid();
      const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
      if (start + packed > central) throw invalid();
      const raw = data.subarray(start, start + packed);
      const bytes = method === 0 ? raw : method === 8 ? inflateBounded(raw, size) : null;
      if (!bytes || bytes.length !== size || crc32(bytes) !== crc) throw invalid();
      return bytes;
    },
  };
}
