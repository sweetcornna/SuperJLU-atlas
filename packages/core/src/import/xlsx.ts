import { matchAll } from '../compat.ts';
import { badFile, xmlText } from './bytes.ts';
import { openZip } from './zip.ts';

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
function unescapeXml(value: string): string {
  const decoded = value.replace(/&(amp|lt|gt|apos|quot|#x[\da-fA-F]+|#\d+);/g, (_, entity: string) => {
    if (entity[0] !== '#') return entities[entity]!;
    const hex = entity[1] === 'x';
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  });
  return decoded.replace(/_x([\da-fA-F]{4})_/g, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16)));
}
function attr(source: string, name: string): string {
  const attributes = /(?:^|\s)([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of matchAll(source, attributes)) {
    if (name === 'sheetId' ? /^[\w.-]+:id$/.test(match[1]!) : match[1] === name) return unescapeXml(match[2] ?? match[3]!);
  }
  return '';
}
function tags(tag: string): RegExp {
  // A literal '<' is illegal even inside an XML attribute value. It starts a new candidate.
  return new RegExp(String.raw`<(/?)(?:[\w.-]+:)?${tag}(?=[\s/>])((?:"[^"<]*"|'[^'<]*'|[^<>"'])*)>`, 'g');
}
function* parts(xml: string, tag: string): Generator<[attributes: string, content: string]> {
  const token = tags(tag);
  let open: { at: number; attributes: string } | undefined;
  for (let match = token.exec(xml); match; match = token.exec(xml)) {
    const attributes = match[2]!;
    if (match[1]) {
      if (open) {
        yield [open.attributes, xml.slice(open.at, match.index)];
        open = undefined;
      }
    } else if (attributes.endsWith('/')) {
      yield [attributes.slice(0, -1), ''];
    } else {
      open = { at: token.lastIndex, attributes };
    }
  }
}
function textNodes(source: string): string {
  const token = tags('rPh');
  const partsWithoutReadings: string[] = [];
  let open = -1;
  let at = 0;
  for (let match = token.exec(source); match; match = token.exec(source)) {
    if (match[1]) {
      if (open < 0) continue;
      partsWithoutReadings.push(source.slice(at, open));
      at = token.lastIndex;
      open = -1;
    } else if (open < 0 && !match[2]!.endsWith('/')) {
      open = match.index;
    }
  }
  const plain = at ? partsWithoutReadings.join('') + source.slice(at) : source;
  const values: string[] = [];
  for (const [, text] of parts(plain, 't')) values.push(unescapeXml(text));
  return values.join('');
}
function* worksheet(xml: string, strings: string[], charge: () => void): Generator<unknown[]> {
  for (const [, contents] of parts(xml, 'row')) {
    charge();
    const row: unknown[] = [];
    let next = 0;
    for (const [attributes, body] of parts(contents, 'c')) {
      charge();
      const label = /^([A-Z]{1,3})[1-9]\d*$/.exec(attr(attributes, 'r'))?.[1];
      const column = label ? [...label].reduce((index, char) => index * 26 + char.charCodeAt(0) - 64, 0) - 1 : next;
      if (column < 0 || column >= 16384) throw badFile('XLSX 单元格列号无效');
      next = column + 1;
      if (!body) continue;
      const type = attr(attributes, 't');
      const raw = parts(body, 'v').next().value?.[1] ?? '';
      const value = type === 'inlineStr' ? textNodes(body) : type === 's' ?
        (/^\d+$/.test(raw) ? strings[Number(raw)] ?? '' : '') : type === 'e' ? '' : unescapeXml(raw);
      if (value !== '') row[column] = value;
    }
    yield row;
  }
}

function resolve(from: string, target: string): string {
  const base = target.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '..') base.pop();
    else if (part && part !== '.') base.push(part);
  }
  return base.join('/');
}
export function* readXlsx(data: Uint8Array): Generator<{ name: string; rows: Iterable<unknown[]> }> {
  const zip = openZip(data);
  const xml = (name: string) => {
    const bytes = zip.read(name);
    return bytes ? xmlText(bytes) : '';
  };
  const root = [...parts(xml('_rels/.rels'), 'Relationship')].find(match => /\/officeDocument$/.test(attr(match[0], 'Type')));
  const workbook = root ? resolve('', attr(root[0], 'Target')) : 'xl/workbook.xml';
  const folder = workbook.slice(0, workbook.lastIndexOf('/') + 1);
  const relations = new Map<string, string>();
  let shared = folder + 'sharedStrings.xml';
  for (const [attributes] of parts(xml(folder + '_rels/' + workbook.slice(folder.length) + '.rels'), 'Relationship')) {
    if (attr(attributes, 'TargetMode') === 'External') continue;
    const target = resolve(workbook, attr(attributes, 'Target'));
    const type = attr(attributes, 'Type');
    if (type.endsWith('/sharedStrings')) shared = target;
    if (type.endsWith('/worksheet')) relations.set(attr(attributes, 'Id'), target);
  }
  const strings: string[] = [];
  for (const [, content] of parts(xml(shared), 'si')) {
    zip.chargeRecords();
    strings.push(textNodes(content));
  }
  const sheets = [...parts(xml(workbook), 'sheet')];
  if (!sheets.length) throw badFile('XLSX 未找到工作表');
  const read = new Set<string>();
  for (const [attributes] of sheets) {
    const target = relations.get(attr(attributes, 'sheetId'));
    if (!target || read.has(target)) continue;
    read.add(target);
    const source = xml(target);
    yield { name: attr(attributes, 'name'), rows: { [Symbol.iterator]: () => worksheet(source, strings, zip.chargeRecords) } };
  }
}
