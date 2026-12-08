import { ParseError } from '../internal.ts';

export type Row = Record<string, unknown>;

export function asRow(value: unknown): Row | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
}

export function readRows(value: unknown, key?: string): { rows: Row[]; total: number | null; invalid: number } | null {
  const datas = asRow(value)?.datas;
  const named = asRow(datas);
  const blocks = [value, datas, ...Object.values(named ?? {})];
  if (key && named && Object.prototype.hasOwnProperty.call(named, key)) blocks.unshift(named[key]);
  for (const block of blocks) {
    const obj = asRow(block);
    const rows: unknown = Array.isArray(block) ? block : obj?.rows;
    if (!Array.isArray(rows)) continue;
    const total = obj?.totalSize ?? obj?.total ?? obj?.totalCount;
    const n = typeof total === 'number' || typeof total === 'string' && /^\d+$/.test(total) ? Number(total) : NaN;
    const records = rows.map(asRow).filter((row): row is Row => row !== undefined);
    return { rows: records, invalid: rows.length - records.length, total: Number.isSafeInteger(n) && n >= 0 ? n : null };
  }
  return null;
}

export function requireRows(value: unknown, key: string) {
  const data = readRows(value, key);
  if (!data) throw new ParseError(key, '教务未返回可读取的数据');
  return data;
}

export function fieldString(row: Row, ...keys: string[]): string {
  for (const key of keys) {
    const raw = row[key];
    // EMAP may return a display object where a scalar was expected.
    const data = asRow(raw);
    const value = data ? data.value ?? data.name ?? data.text ?? data.id : raw;
    if (typeof value === 'number' || typeof value === 'string' && value.trim()) return String(value).trim();
  }
  return '';
}
