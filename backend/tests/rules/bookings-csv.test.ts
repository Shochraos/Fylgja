import { expect, test } from 'bun:test';
import { bookingsCsv, type ExportRow } from '../../src/exports/bookings-csv';

const header = '"account","iban","booking_date","value_date","amount","currency","description","bank_reference","category"';

const base: ExportRow = {
  account: 'Giro',
  iban: 'DE02500105170000000000',
  bookingDate: '2026-11-03',
  valueDate: '2026-11-04',
  amountMinor: -1234n,
  currency: 'EUR',
  description: 'Rent',
  bankReference: 'REF-1',
  category: 'Home',
};

function lines(rows: readonly ExportRow[]): string[] {
  const text = bookingsCsv(rows);
  expect(text.startsWith('\uFEFF')).toBe(true);
  expect(text.endsWith('\r\n')).toBe(true);
  return text.slice(1, -2).split('\r\n');
}

function line(row: Partial<ExportRow>): string {
  const [, body] = lines([{ ...base, ...row }]);
  return body ?? '';
}

function amount(amountMinor: bigint, currency: string): string {
  return line({ amountMinor, currency }).split(',')[4] ?? '';
}

function field(row: Partial<ExportRow>, index: number): string {
  return line(row).split('","')[index] ?? '';
}

test('no rows give the byte order mark, the header and a CRLF', () => {
  expect(bookingsCsv([])).toBe(`\uFEFF${header}\r\n`);
});

test('every field is quoted, rows end with CRLF in the given order', () => {
  const second = {
    ...base,
    account: 'Savings',
    bookingDate: '2026-11-05',
    amountMinor: 5n,
    description: null,
    bankReference: null,
    category: null,
  };
  expect(bookingsCsv([base, second])).toBe(
    `\uFEFF${header}\r\n` +
      '"Giro","DE02500105170000000000","2026-11-03","2026-11-04","-12.34","EUR","Rent","REF-1","Home"\r\n' +
      '"Savings","DE02500105170000000000","2026-11-05","2026-11-04","0.05","EUR","","",""\r\n',
  );
});

test('an inner quote is doubled and a comma or line break stays inside the quotes', () => {
  expect(bookingsCsv([{ ...base, description: 'say "hi", then\r\nleave' }])).toBe(
    `\uFEFF${header}\r\n"Giro","DE02500105170000000000","2026-11-03","2026-11-04","-12.34","EUR","say ""hi"", then\r\nleave","REF-1","Home"\r\n`,
  );
});

test('amounts use the currency exponent without floats', () => {
  expect(amount(-1234n, 'EUR')).toBe('"-12.34"');
  expect(amount(5n, 'EUR')).toBe('"0.05"');
  expect(amount(-5n, 'EUR')).toBe('"-0.05"');
  expect(amount(0n, 'EUR')).toBe('"0.00"');
  expect(amount(1234n, 'JPY')).toBe('"1234"');
  expect(amount(-1234n, 'JPY')).toBe('"-1234"');
  expect(amount(1234n, 'KWD')).toBe('"1.234"');
  expect(amount(-5n, 'KWD')).toBe('"-0.005"');
  expect(amount(9_007_199_254_740_993n, 'EUR')).toBe('"90071992547409.93"');
  expect(amount(-9_007_199_254_740_993n, 'EUR')).toBe('"-90071992547409.93"');
});

test('text fields that a spreadsheet would run as a formula get a leading quote', () => {
  expect(field({ description: '=SUM(A1)' }, 6)).toBe("'=SUM(A1)");
  expect(field({ description: '-x' }, 6)).toBe("'-x");
  expect(field({ description: '+1' }, 6)).toBe("'+1");
  expect(field({ description: '@cmd' }, 6)).toBe("'@cmd");
  expect(field({ description: '\tx' }, 6)).toBe("'\tx");
  expect(field({ description: '\rx' }, 6)).toBe("'\rx");
  expect(field({ description: 'a=b' }, 6)).toBe('a=b');
  expect(field({ description: '\nhello' }, 6)).toBe("'\nhello");
  expect(field({ account: '=Giro' }, 0)).toBe('"\'=Giro');
  expect(field({ bankReference: '-REF' }, 7)).toBe("'-REF");
  expect(field({ category: '@Home' }, 8)).toBe('\'@Home"');
});

test('a formula behind leading whitespace or with a fullwidth sign gets a leading quote', () => {
  expect(field({ description: ' =1+1' }, 6)).toBe("' =1+1");
  expect(field({ description: '\n=1+1' }, 6)).toBe("'\n=1+1");
  expect(field({ description: '\u00a0=1+1' }, 6)).toBe("'\u00a0=1+1");
  expect(field({ description: '\u3000=1+1' }, 6)).toBe("'\u3000=1+1");
  expect(field({ description: ' \u00a0\u3000+1' }, 6)).toBe("' \u00a0\u3000+1");
  expect(field({ description: '＝1+1' }, 6)).toBe("'＝1+1");
  expect(field({ description: '＋1' }, 6)).toBe("'＋1");
  expect(field({ description: '－1' }, 6)).toBe("'－1");
  expect(field({ description: '＠cmd' }, 6)).toBe("'＠cmd");
  expect(field({ account: ' -Giro' }, 0)).toBe('"\' -Giro');
});

test('leading whitespace before anything but a formula sign stays unprefixed', () => {
  expect(field({ description: ' hello' }, 6)).toBe(' hello');
  expect(field({ description: '\u00a0hello' }, 6)).toBe('\u00a0hello');
  expect(field({ description: ' ' }, 6)).toBe(' ');
  expect(field({ description: 'x=1' }, 6)).toBe('x=1');
});

test('the amount, dates, IBAN and currency are never prefixed', () => {
  expect(line({ amountMinor: -1234n })).toBe(
    '"Giro","DE02500105170000000000","2026-11-03","2026-11-04","-12.34","EUR","Rent","REF-1","Home"',
  );
});
