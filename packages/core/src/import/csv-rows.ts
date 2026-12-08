import { badFile } from './bytes.ts';

const maxColumns = 16_384;

export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  const separator = delimiter.length === 1 ? delimiter.charCodeAt(0) : NaN;
  let row: string[] = [], value = '', quoted = false, fieldStart = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charCodeAt(i);
    if (quoted) {
      if (char !== 34) continue;
      if (text.charCodeAt(i + 1) === 34) {
        value += text.slice(start, i + 1);
        i++;
      } else {
        value += text.slice(start, i);
        quoted = false;
      }
      start = i + 1;
    } else if (char === 34 && i === fieldStart) {
      quoted = true;
      start = i + 1;
    } else if (char === separator || char === 13 || char === 10) {
      row.push(value + text.slice(start, i));
      value = '';
      if (char === separator) {
        if (row.length === maxColumns) throw badFile('CSV 每行最多支持 16384 列');
      } else {
        rows.push(row);
        row = [];
        if (char === 13 && text.charCodeAt(i + 1) === 10) i++;
      }
      fieldStart = start = i + 1;
    }
  }
  if (quoted) throw badFile('CSV 中有未闭合的引号');
  if (fieldStart < text.length || row.length) rows.push([...row, value + text.slice(start)]);
  return rows;
}
