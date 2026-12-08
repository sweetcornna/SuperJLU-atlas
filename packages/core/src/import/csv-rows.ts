import { badFile } from './bytes.ts';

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
