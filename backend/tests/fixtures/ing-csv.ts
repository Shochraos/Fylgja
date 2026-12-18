// Writes synthetic ING account CSV exports for tests. Use made-up names and amounts only.

export interface CsvRow {
  readonly bookingDate: string;
  readonly valueDate?: string;
  readonly amountMinor: bigint;
  readonly counterparty?: string;
  readonly bookingText?: string;
  readonly purpose?: string;
  readonly reference?: string;
}

export interface IngCsvOptions {
  readonly iban: string;
  readonly from: string;
  readonly to: string;
  readonly openingMinor: bigint;
  /** Oldest first; the file lists them newest first. */
  readonly rows: readonly CsvRow[];
  readonly currency?: string;
  readonly mutate?: (lines: string[]) => string[];
}

export const ingCsvHeader =
  'Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Referenz;Saldo;Währung;Betrag;Währung';

const note =
  'In der CSV-Datei finden Sie alle bereits gebuchten Umsätze. Die vorgemerkten Umsätze werden nicht aufgenommen, auch wenn sie in Ihrem Internetbanking angezeigt werden.';

export function germanDate(day: string): string {
  const [year, month, date] = day.split('-');
  return `${date}.${month}.${year}`;
}

export function germanAmount(minor: bigint): string {
  const sign = minor < 0n ? '-' : '';
  const digits = (minor < 0n ? -minor : minor).toString().padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, '.');
  return `${sign}${whole},${digits.slice(-2)}`;
}

function metadataLines(options: IngCsvOptions, closingMinor: bigint, currency: string): string[] {
  const iban = options.iban.replace(/(.{4})(?=.)/g, '$1 ');
  return [
    `Umsatzanzeige;Datei erstellt am: ${germanDate(options.to)} 09:30`,
    '',
    `IBAN;${iban}`,
    'Kontoname;Girokonto',
    'Bank;ING',
    'Kunde;Erika Mustermann',
    `Zeitraum;${germanDate(options.from)} - ${germanDate(options.to)}`,
    `Saldo;${germanAmount(closingMinor)};${currency}`,
    '',
    'Sortierung;Datum absteigend',
    '',
    note,
    '',
  ];
}

function rowLine(row: CsvRow, balanceMinor: bigint, currency: string): string {
  return [
    germanDate(row.bookingDate),
    germanDate(row.valueDate ?? row.bookingDate),
    row.counterparty ?? '',
    row.bookingText ?? '',
    row.purpose ?? '',
    row.reference ?? '',
    germanAmount(balanceMinor),
    currency,
    germanAmount(row.amountMinor),
    currency,
  ].join(';');
}

/** Windows-1252 for the characters the fixtures use: code points below 0x100 as one byte, `€` as 0x80. */
function windows1252(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => {
    const code = char.codePointAt(0) ?? 0;
    if (char === '€') return 0x80;
    if (code < 0x100) return code;
    throw new Error(`fixture text has no Windows-1252 byte: U+${code.toString(16)}`);
  });
}

export function ingCsv(options: IngCsvOptions): Uint8Array {
  const currency = options.currency ?? 'EUR';
  let balance = options.openingMinor;
  const rowLines = options.rows.map((row) => {
    balance += row.amountMinor;
    return rowLine(row, balance, currency);
  });
  const lines = [...metadataLines(options, balance, currency), ingCsvHeader, ...rowLines.reverse()];
  const edited = options.mutate ? options.mutate(lines) : lines;
  return windows1252(`${edited.join('\n')}\n`);
}
