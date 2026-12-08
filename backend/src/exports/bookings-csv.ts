export interface ExportRow {
  readonly account: string;
  readonly iban: string;
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly description: string | null;
  readonly bankReference: string | null;
  readonly category: string | null;
}

const byteOrderMark = '\uFEFF';

const lineEnd = '\r\n';

const header = ['account', 'iban', 'booking_date', 'value_date', 'amount', 'currency', 'description', 'bank_reference', 'category'];

const formulaStart = /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/u;

function quoted(field: string): string {
  return `"${field.replaceAll('"', '""')}"`;
}

function text(value: string | null): string {
  if (value === null) return '';
  return formulaStart.test(value) ? `'${value}` : value;
}

function exponent(currency: string): number {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  if (digits === undefined) throw new Error(`no minor unit for ${currency}`);
  return digits;
}

function decimal(amountMinor: bigint, digits: number): string {
  const sign = amountMinor < 0n ? '-' : '';
  const magnitude = (amountMinor < 0n ? -amountMinor : amountMinor).toString();
  if (digits === 0) return `${sign}${magnitude}`;
  const padded = magnitude.padStart(digits + 1, '0');
  return `${sign}${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}

function fields(row: ExportRow, digits: number): string[] {
  return [
    text(row.account),
    row.iban,
    row.bookingDate,
    row.valueDate,
    decimal(row.amountMinor, digits),
    row.currency,
    text(row.description),
    text(row.bankReference),
    text(row.category),
  ];
}

function line(values: readonly string[]): string {
  return `${values.map(quoted).join(',')}${lineEnd}`;
}

function exponents(): (currency: string) => number {
  const known = new Map<string, number>();
  return (currency) => {
    const cached = known.get(currency);
    if (cached !== undefined) return cached;
    const digits = exponent(currency);
    known.set(currency, digits);
    return digits;
  };
}

export function bookingsCsv(rows: readonly ExportRow[]): string {
  const digitsOf = exponents();
  return `${byteOrderMark}${line(header)}${rows.map((row) => line(fields(row, digitsOf(row.currency)))).join('')}`;
}
