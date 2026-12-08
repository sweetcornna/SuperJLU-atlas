import { badFile, utf16 } from './bytes.ts';

const invalid = () => badFile('XLS 文件已损坏或不是 BIFF8 工作簿');
const endChain = 0xfffffffe;
const free = 0xffffffff;
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const dataOf = (view: DataView) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

function workbookStream(data: Uint8Array): Uint8Array {
  if (data.length < 512) throw invalid();
  const header = viewOf(data);
  if (header.getUint32(0) !== 0xd0cf11e0 || header.getUint32(4) !== 0xa1b11ae1 || header.getUint16(28, true) !== 0xfffe) throw invalid();
  const major = header.getUint16(26, true), shift = header.getUint16(30, true), miniShift = header.getUint16(32, true);
  if (!(major === 3 && shift === 9 || major === 4 && shift === 12) || miniShift !== 6) throw invalid();
  const sectorSize = 1 << shift, miniSize = 1 << miniShift;
  const sectors = Math.floor(data.length / sectorSize) - 1;
  const sector = (id: number): Uint8Array => {
    if (id >= sectors) throw invalid();
    return data.subarray((id + 1) * sectorSize, (id + 2) * sectorSize);
  };
  const get = (at: number) => header.getUint32(at, true);
  const count = get(44), directoryId = get(48), cutoff = get(56);
  const miniFatStart = get(60), miniFatCount = get(64);
  let difat = get(68);
  const difatCount = get(72);
  if (!count || count > sectors || difatCount > sectors || miniFatCount > sectors || cutoff !== 4096) throw invalid();
  const fatIds = new Set<number>();
  const remember = (id: number) => {
    if (id === free) return;
    if (id >= sectors || fatIds.has(id)) throw invalid();
    fatIds.add(id);
  };
  for (let i = 0; i < 109; i++) remember(get(76 + i * 4));
  const seen = new Set<number>();
  for (let i = 0; i < difatCount; i++) {
    if (seen.has(difat)) throw invalid();
    seen.add(difat);
    const list = viewOf(sector(difat));
    for (let at = 0; at < sectorSize - 4; at += 4) remember(list.getUint32(at, true));
    difat = list.getUint32(sectorSize - 4, true);
  }
  if (fatIds.size !== count) throw invalid();
  const fat: number[] = [];
  for (const id of fatIds) {
    const table = viewOf(sector(id));
    for (let at = 0; at < sectorSize; at += 4) fat.push(table.getUint32(at, true));
  }

  function chain(initial: number, table: number[], block: (id: number) => Uint8Array, width: number, size?: number): Uint8Array {
    if (size !== undefined && (size < 0 || size > data.length)) throw invalid();
    if (size === 0) return new Uint8Array();
    const used = new Set<number>();
    for (let id = initial; id !== endChain; id = table[id]!) {
      if (id >= table.length || used.has(id) || (used.size + 1) * width > data.length) throw invalid();
      used.add(id);
      if (size !== undefined && used.size * width >= size) break;
    }
    const length = size ?? used.size * width;
    if (used.size * width < length) throw invalid();
    const result = new Uint8Array(length);
    let position = 0;
    for (const id of used) {
      const bytes = block(id);
      if (bytes.length !== width) throw invalid();
      result.set(bytes.subarray(0, length - position), position);
      position += width;
    }
    return result;
  }

  const directory = viewOf(chain(directoryId, fat, sector, sectorSize));
  let root: { start: number; size: number } | undefined, book: { start: number; size: number } | undefined;
  for (let offset = 0; offset + 128 <= directory.byteLength; offset += 128) {
    const nameLength = directory.getUint16(offset + 64, true), kind = directory.getUint8(offset + 66);
    if (!kind) continue;
    if (nameLength < 2 || nameLength > 64 || nameLength % 2) throw invalid();
    const name = utf16(dataOf(directory).subarray(offset, offset + nameLength - 2), true);
    if (kind !== 5 && (kind !== 2 || !/^(?:Workbook|Book)$/i.test(name))) continue;
    if (major === 4 && directory.getUint32(offset + 124, true)) throw invalid();
    const stream = { start: directory.getUint32(offset + 116, true), size: directory.getUint32(offset + 120, true) };
    if (kind === 5) root = stream;
    else book ??= stream;
  }
  if (!book) throw invalid();
  if (book.size >= cutoff) return chain(book.start, fat, sector, sectorSize, book.size);
  if (!root || !miniFatCount) throw invalid();
  const miniFatBytes = viewOf(chain(miniFatStart, fat, sector, sectorSize, miniFatCount * sectorSize));
  const miniFat = Array.from({ length: miniFatBytes.byteLength / 4 }, (_, i) => miniFatBytes.getUint32(i * 4, true));
  const miniStream = chain(root.start, fat, sector, sectorSize, root.size);
  return chain(book.start, miniFat, id => miniStream.subarray(id * miniSize, (id + 1) * miniSize), miniSize, book.size);
}

interface RecordData { type: number; data: Uint8Array; offset: number }
function* records(bytes: Uint8Array, start: number): Generator<RecordData> {
  const view = viewOf(bytes);
  for (let offset = start; offset + 4 <= bytes.length;) {
    const type = view.getUint16(offset, true), size = view.getUint16(offset + 2, true);
    const next = offset + 4 + size;
    if (next > bytes.length) throw invalid();
    yield { type, data: bytes.subarray(offset + 4, next), offset };
    offset = next;
    if (type === 0x000a) return;
  }
  throw invalid();
}

class Segments {
  chunks: Uint8Array[];
  index = 0;
  offset = 0;
  constructor(chunks: Uint8Array[]) { this.chunks = chunks; }
  advance() {
    if (!this.chunks[++this.index]?.length) throw invalid();
    this.offset = 0;
  }
  byte() {
    if (this.offset === this.chunks[this.index]!.length) this.advance();
    return this.chunks[this.index]![this.offset++]!;
  }
  integer(size: number) {
    let value = 0;
    for (let i = 0; i < size; i++) value |= this.byte() << (8 * i);
    return value >>> 0;
  }
  string(lengthBytes: 1 | 2): string {
    const length = this.integer(lengthBytes);
    const options = this.byte();
    const runs = options & 8 ? this.integer(2) : 0;
    const extension = options & 4 ? this.integer(4) : 0;
    let wide = options & 1, text = '';
    for (let i = 0; i < length; i++) {
      if (this.offset === this.chunks[this.index]!.length) {
        this.advance();
        wide = this.byte() & 1;
      }
      if (wide && this.offset + 2 > this.chunks[this.index]!.length) throw invalid();
      text += String.fromCharCode(this.integer(wide ? 2 : 1));
    }
    let skip = runs * 4 + extension;
    while (skip > 0) {
      if (this.offset === this.chunks[this.index]!.length) this.advance();
      const count = Math.min(skip, this.chunks[this.index]!.length - this.offset);
      this.offset += count;
      skip -= count;
    }
    return text;
  }
}

function chunksFor(items: RecordData[], index: number): Uint8Array[] {
  const chunks = [items[index]!.data];
  while (items[++index]?.type === 0x003c) chunks.push(items[index]!.data);
  return chunks;
}

function rk(word: number): number {
  let value: number;
  if (word & 2) value = word >> 2;
  else {
    const buffer = new DataView(new ArrayBuffer(8));
    buffer.setInt32(4, word & ~3, true);
    value = buffer.getFloat64(0, true);
  }
  return word & 1 ? value / 100 : value;
}

function readSheet(data: Uint8Array, offset: number, strings: string[]): unknown[][] {
  const items = [...records(data, offset)];
  if (items[0]?.type !== 0x0809) throw invalid();
  const rows: unknown[][] = [];
  let formula: [number, number] | null = null;
  function write(row: number, column: number, value: unknown) {
    if (column >= 256) throw invalid();
    rows[row] ??= [];
    rows[row]![column] = value;
  }
  for (let index = 1; index < items.length; index++) {
    const { type, data: bytes } = items[index]!;
    const view = viewOf(bytes);
    if (type === 0x0207 && formula) {
      write(...formula, new Segments(chunksFor(items, index)).string(2));
      formula = null;
      continue;
    }
    if (![0x00fd, 0x0203, 0x027e, 0x00bd, 0x0006, 0x0204].includes(type)) continue;
    const row = view.getUint16(0, true), column = view.getUint16(2, true);
    switch (type) {
      case 0x00fd: {
        const value = strings[view.getUint32(6, true)];
        if (value === undefined) throw invalid();
        write(row, column, value);
        break;
      }
      case 0x0203: write(row, column, view.getFloat64(6, true)); break;
      case 0x027e: write(row, column, rk(view.getUint32(6, true))); break;
      case 0x00bd: {
        const last = view.getUint16(bytes.length - 2, true);
        if (last < column || bytes.length !== 6 + 6 * (last - column + 1)) throw invalid();
        for (let col = column; col <= last; col++) write(row, col, rk(view.getUint32(6 + (col - column) * 6, true)));
        break;
      }
      case 0x0006:
        if (view.getUint16(12, true) !== 0xffff) write(row, column, view.getFloat64(6, true));
        else if (bytes[6] === 0) formula = [row, column];
        else if (bytes[6] === 1) write(row, column, bytes[8] === 1);
        break;
      case 0x0204: write(row, column, new Segments([bytes.subarray(6), ...chunksFor(items, index).slice(1)]).string(2)); break;
    }
  }
  return rows;
}

export function* readXls(file: Uint8Array): Generator<{ name: string; rows: unknown[][] }> {
  const data = workbookStream(file);
  const globals = [...records(data, 0)];
  const header = globals[0];
  if (header?.type !== 0x0809 || viewOf(header.data).getUint16(0, true) !== 0x0600) throw invalid();
  const strings: string[] = [], sheets: { name: string; offset: number }[] = [];
  for (let i = 0; i < globals.length; i++) {
    const record = globals[i]!;
    if (record.type === 0x002f) throw badFile('暂不支持加密的 XLS 文件');
    if (record.type === 0x0085 && record.data[5] === 0) {
      sheets.push({ offset: viewOf(record.data).getUint32(0, true), name: new Segments([record.data.subarray(6)]).string(1) });
    }
    if (record.type === 0x00fc) {
      const sst = new Segments(chunksFor(globals, i));
      const count = sst.integer(4), unique = sst.integer(4);
      if (unique > count || unique > data.length / 3) throw invalid();
      for (let j = 0; j < unique; j++) strings.push(sst.string(2));
    }
  }
  if (!sheets.length) throw badFile('XLS 未找到工作表');
  const starts = [...new Set(sheets.map(sheet => sheet.offset))].sort((a, b) => a - b);
  if (starts.length !== sheets.length || starts[0]! <= globals[globals.length - 1]!.offset) throw invalid();
  const ends = new Map(starts.map((start, index) => [start, starts[index + 1] ?? data.length]));
  for (const sheet of sheets) yield { name: sheet.name, rows: readSheet(data.subarray(0, ends.get(sheet.offset)!), sheet.offset, strings) };
}
