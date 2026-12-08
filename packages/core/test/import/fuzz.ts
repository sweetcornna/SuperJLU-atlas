import { ParseError } from '../../src/internal.ts';
import { importGrades } from '../../src/import/index.ts';

export function fuzzSpreadsheet(bytes: Uint8Array) {
  for (const kind of ['xlsx', 'xls']) {
    try { importGrades('fuzz.' + kind, bytes); } catch (error) {
      if (!(error instanceof ParseError)) throw error;
    }
  }
}

if (process.argv[1]?.endsWith('/fuzz.ts') && process.argv[2]) {
  const { readFileSync } = await import('node:fs');
  fuzzSpreadsheet(readFileSync(process.argv[2]));
}
