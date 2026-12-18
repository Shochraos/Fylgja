import { isStorableText } from '../banking/storable-text';
import { isCalendarDate } from '../dates/calendar-date';
import { isImportDay, isStorableMinor } from './import-bounds';
import type { FileRefusal, ImportFile, ImportFormat, ImportRow } from './import-file';

// ING's account export ("Umsatzanzeige"): Windows-1252, `;` without quoting, metadata lines, then this header and rows newest first.
const ingHeader = 'Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Referenz;Saldo;Währung;Betrag;Währung';
const unicodeMarks: readonly (readonly number[])[] = [
  [0xef, 0xbb, 0xbf],
  [0xff, 0xfe],
  [0xfe, 0xff],
];
const unassignedBytes = new Set([0x81, 0x8d, 0x8f, 0x90, 0x9d]);
const amountPattern = /^-?\d{1,3}(\.\d{3})*,\d{2}$/;
const ibanPattern = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;

type RowFields = readonly [string, string, string, string, string, string, string, string, string, string];
type Metadata = Omit<ImportFile, 'rows'>;
type Refused = { readonly kind: 'refused'; readonly reason: FileRefusal };
type Read<T> = { readonly kind: 'read'; readonly value: T } | Refused;

const refused = (reason: FileRefusal): Refused => ({ kind: 'refused', reason });
const unreadable = refused('importUnreadable');
const read = <T>(value: T): Read<T> => ({ kind: 'read', value });

function textLines(bytes: Uint8Array): string[] | undefined {
  const marked = unicodeMarks.some((mark) => mark.every((byte, at) => bytes[at] === byte));
  if (marked || bytes.some((byte) => unassignedBytes.has(byte))) return undefined;
  const lines = new TextDecoder('windows-1252').decode(bytes).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

function isoDay(text: string): string | undefined {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  const day = match ? `${match[3]}-${match[2]}-${match[1]}` : undefined;
  return isCalendarDate(day) && isImportDay(day) ? day : undefined;
}

function minorUnits(text: string | undefined): bigint | undefined {
  if (text === undefined || !amountPattern.test(text)) return undefined;
  const minor = BigInt(text.replace(/[.,]/g, ''));
  return isStorableMinor(minor) ? minor : undefined;
}

function currencyRefusal(code: string, accountCurrency: string): FileRefusal | undefined {
  if (!/^[A-Z]{3}$/.test(code)) return 'importUnreadable';
  return code === accountCurrency ? undefined : 'importCurrencyMismatch';
}

/** The values after the key of the one metadata line `key;value[;unit]`, if exactly one such line holds `count` values. */
function metadataValues(lines: readonly string[], key: string, count: number): readonly string[] {
  const found = lines.filter((line) => line.startsWith(`${key};`)).map((line) => line.split(';').slice(1));
  const values = found[0];
  return found.length === 1 && values?.length === count ? values : [];
}

function readPeriod(text: string | undefined): { readonly from: string; readonly to: string } | undefined {
  const match = text === undefined ? null : /^(\S+) - (\S+)$/.exec(text);
  const from = isoDay(match?.[1] ?? '');
  const to = isoDay(match?.[2] ?? '');
  return from && to && from <= to ? { from, to } : undefined;
}

function readMetadata(lines: readonly string[], accountCurrency: string): Read<Metadata> {
  const iban = metadataValues(lines, 'IBAN', 1)[0]?.replaceAll(' ', '').toUpperCase();
  const period = readPeriod(metadataValues(lines, 'Zeitraum', 1)[0]);
  const [closingText, currency] = metadataValues(lines, 'Saldo', 2);
  const closingMinor = minorUnits(closingText);
  if (!iban || !ibanPattern.test(iban) || !period || closingMinor === undefined || currency === undefined) return unreadable;
  const refusal = currencyRefusal(currency, accountCurrency);
  return refusal ? refused(refusal) : read({ iban, ...period, currency, closingMinor });
}

function rowTexts(counterparty: string, bookingText: string, purpose: string): Pick<ImportRow, 'description' | 'counterparty'> {
  const description = purpose || bookingText;
  const name = counterparty.trim();
  return { ...(description ? { description } : {}), ...(name ? { counterparty: name } : {}) };
}

function isRowFields(fields: readonly string[]): fields is RowFields {
  return fields.length === 10;
}

function readRow(line: string, accountCurrency: string): Read<ImportRow> {
  const fields = line.split(';');
  if (!isRowFields(fields)) return unreadable;
  const [booking, value, counterparty, bookingText, purpose, reference, balance, balanceCurrency, amount, currency] = fields;
  const bookingDate = isoDay(booking);
  const valueDate = isoDay(value);
  const amountMinor = minorUnits(amount);
  const balanceMinor = minorUnits(balance);
  const texts = [counterparty, bookingText, purpose, reference];
  if (!bookingDate || !valueDate || amountMinor === undefined || balanceMinor === undefined || !texts.every(isStorableText))
    return unreadable;
  const refusal = currencyRefusal(balanceCurrency, accountCurrency) ?? currencyRefusal(currency, accountCurrency);
  if (refusal) return refused(refusal);
  return read({ bookingDate, valueDate, amountMinor, balanceMinor, currency, ...rowTexts(counterparty, bookingText, purpose) });
}

function readRows(lines: readonly string[], accountCurrency: string): Read<readonly ImportRow[]> {
  const rows: ImportRow[] = [];
  for (const line of lines) {
    const row = readRow(line, accountCurrency);
    if (row.kind === 'refused') return row;
    rows.push(row.value);
  }
  return read(rows);
}

/**
 * Rows newest first: dated inside the period, descending, each balance the next older balance plus its amount, the newest
 * balance the closing one, and the balance before the oldest row storable too.
 */
function isConsistent(rows: readonly ImportRow[], { from, to, closingMinor }: Metadata): boolean {
  const chained = rows.every((row, at) => {
    const older = rows[at + 1];
    const inPeriod = row.bookingDate >= from && row.bookingDate <= to;
    return inPeriod && (!older || (older.bookingDate <= row.bookingDate && older.balanceMinor + row.amountMinor === row.balanceMinor));
  });
  const oldest = rows.at(-1);
  const openingStorable = oldest === undefined || isStorableMinor(oldest.balanceMinor - oldest.amountMinor);
  return chained && openingStorable && (rows[0]?.balanceMinor ?? closingMinor) === closingMinor;
}

export const parseIngCsv: ImportFormat = (bytes, accountCurrency) => {
  const lines = textLines(bytes);
  const headerAt = lines?.indexOf(ingHeader) ?? -1;
  if (!lines || headerAt < 0) return unreadable;
  const metadata = readMetadata(lines.slice(0, headerAt), accountCurrency);
  if (metadata.kind === 'refused') return metadata;
  const rows = readRows(lines.slice(headerAt + 1), accountCurrency);
  if (rows.kind === 'refused') return rows;
  if (!isConsistent(rows.value, metadata.value)) return unreadable;
  return { kind: 'parsed', file: { ...metadata.value, rows: [...rows.value].reverse() } };
};
