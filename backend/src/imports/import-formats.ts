import type { ImportFormat } from './import-file';
import { parseIngCsv } from './ing-csv';

const formats: ReadonlyMap<string, ImportFormat> = new Map([['50010517', parseIngCsv]]);

/** The export format profile of the bank with `bankCode`, if the app reads that bank's files. */
export function importFormatFor(bankCode: string): ImportFormat | undefined {
  return formats.get(bankCode);
}
