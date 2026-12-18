import { describe, expect, test } from 'bun:test';
import { importFormatFor } from '../../src/imports/import-formats';
import { parseIngCsv } from '../../src/imports/ing-csv';
import { type CsvRow, germanAmount, ingCsv } from '../fixtures/ing-csv';

const iban = 'DE89370400440532013000';
const period = { iban, from: '2026-03-01', to: '2026-03-04', openingMinor: 100000n };
const rows: readonly CsvRow[] = [
  {
    bookingDate: '2026-03-02',
    amountMinor: -123456n,
    counterparty: '  Muster Möbel GmbH ',
    bookingText: 'Lastschrift',
    purpose: 'Rechnung 4711 Tisch für 1.234,56 €',
    reference: 'REF0001',
  },
  { bookingDate: '2026-03-03', valueDate: '2026-03-02', amountMinor: 250000n, counterparty: 'Beispiel AG', bookingText: 'Gehalt/Rente' },
  { bookingDate: '2026-03-03', amountMinor: -50n, bookingText: 'Entgelt', purpose: 'Kontoführung' },
];
// Line positions in the generated file: 13 metadata lines, the header, then the rows newest first.
const header = 13;
const [newest, middle, oldest] = [14, 15, 16];
const validFile = (mutate?: (lines: string[]) => string[]) => ingCsv({ ...period, rows, ...(mutate ? { mutate } : {}) });

const replaceLine = (index: number, edit: (line: string) => string) => (lines: string[]) =>
  lines.map((line, at) => (at === index ? edit(line) : line));
const withField = (line: string, field: number, value: string) =>
  line
    .split(';')
    .map((text, at) => (at === field ? value : text))
    .join(';');
const editField = (index: number, field: number, value: string) => replaceLine(index, (line) => withField(line, field, value));
const dropMetadata = (key: string) => (lines: string[]) => lines.filter((line) => !line.startsWith(`${key};`));
const rowCurrencies = (currency: string) => (lines: string[]) =>
  lines.map((line, at) => (at > header ? withField(withField(line, 7, currency), 9, currency) : line));

describe('ING CSV format', () => {
  test('a valid export parses to its bookings oldest first with exact amounts', () => {
    expect(parseIngCsv(validFile(), 'EUR')).toStrictEqual({
      kind: 'parsed',
      file: {
        iban,
        from: '2026-03-01',
        to: '2026-03-04',
        currency: 'EUR',
        closingMinor: 226494n,
        rows: [
          {
            bookingDate: '2026-03-02',
            valueDate: '2026-03-02',
            amountMinor: -123456n,
            balanceMinor: -23456n,
            currency: 'EUR',
            description: 'Rechnung 4711 Tisch für 1.234,56 €',
            counterparty: 'Muster Möbel GmbH',
          },
          {
            bookingDate: '2026-03-03',
            valueDate: '2026-03-02',
            amountMinor: 250000n,
            balanceMinor: 226544n,
            currency: 'EUR',
            description: 'Gehalt/Rente',
            counterparty: 'Beispiel AG',
          },
          {
            bookingDate: '2026-03-03',
            valueDate: '2026-03-03',
            amountMinor: -50n,
            balanceMinor: 226494n,
            currency: 'EUR',
            description: 'Kontoführung',
          },
        ],
      },
    });
  });

  test('carriage returns at line ends are accepted', () => {
    expect(
      parseIngCsv(
        validFile((lines) => lines.map((line) => `${line}\r`)),
        'EUR',
      ),
    ).toStrictEqual(parseIngCsv(validFile(), 'EUR'));
  });

  test('an export without rows takes its closing balance from the metadata', () => {
    expect(parseIngCsv(ingCsv({ ...period, openingMinor: 5000000n, rows: [] }), 'EUR')).toStrictEqual({
      kind: 'parsed',
      file: { iban, from: '2026-03-01', to: '2026-03-04', currency: 'EUR', closingMinor: 5000000n, rows: [] },
    });
  });

  test.each([
    ['a different header', replaceLine(header, (line) => line.replace('Wertstellungsdatum', 'Valuta'))],
    ['a row with 9 fields', replaceLine(newest, (line) => line.split(';').slice(0, 9).join(';'))],
    ['a date not in the calendar', editField(middle, 1, '31.02.2026')],
    ['an amount without thousands separator', editField(oldest, 8, '-1234,56')],
    ['an amount with one decimal', editField(newest, 8, '-0,5')],
    ['booking dates not descending', editField(oldest, 0, '04.03.2026')],
    ['a row after the period', editField(newest, 0, '05.03.2026')],
    ['a row before the period', editField(oldest, 0, '28.02.2026')],
    ['a broken running balance', editField(middle, 6, germanAmount(226545n))],
    [
      'a closing balance other than the newest row balance',
      (lines: string[]) => lines.map((line) => line.replace('Saldo;2.264,94;', 'Saldo;2.264,95;')),
    ],
    ['no IBAN line', dropMetadata('IBAN')],
    ['no Zeitraum line', dropMetadata('Zeitraum')],
    ['no Saldo line', dropMetadata('Saldo')],
    ['a NUL in a text field', editField(oldest, 4, 'Rechnung\u0000')],
    ['a UTF-8 byte order mark', replaceLine(0, (line) => `\u00ef\u00bb\u00bf${line}`)],
    [
      'a period that starts in year 0',
      (lines: string[]) => lines.map((line) => line.replace('Zeitraum;01.03.2026', 'Zeitraum;01.01.0000')),
    ],
  ])('%s is unreadable', (_name, mutate) => {
    expect(parseIngCsv(validFile(mutate), 'EUR')).toStrictEqual({ kind: 'refused', reason: 'importUnreadable' });
  });

  test.each([
    ['an amount', 2n ** 62n, -(2n ** 63n) - 1n],
    ['a balance', 2n ** 63n - 2n, 2n],
    ['an opening balance', 2n ** 63n, -2n],
    ['a negative opening balance', -(2n ** 63n) - 1n, 2n],
  ])('%s beyond a 64-bit integer is unreadable while the running balance still adds up', (_name, openingMinor, amountMinor) => {
    const file = ingCsv({ ...period, openingMinor, rows: [{ bookingDate: '2026-03-02', amountMinor, bookingText: 'Gutschrift' }] });
    expect(parseIngCsv(file, 'EUR')).toStrictEqual({ kind: 'refused', reason: 'importUnreadable' });
  });

  test.each([
    ['the rows', rowCurrencies('USD')],
    ['the closing balance', (lines: string[]) => lines.map((line) => line.replace(/^(Saldo;[^;]*;)EUR$/, '$1USD'))],
  ])('another currency in %s is a currency mismatch', (_name, mutate) => {
    expect(parseIngCsv(validFile(mutate), 'EUR')).toStrictEqual({ kind: 'refused', reason: 'importCurrencyMismatch' });
  });

  test('the ING bank code selects the ING profile and other banks have none', () => {
    expect(importFormatFor('50010517')).toBe(parseIngCsv);
    expect(importFormatFor('12345678')).toBeUndefined();
  });
});
