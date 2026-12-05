import { expect, test } from 'bun:test';
import type { FinTSTransport, Segment } from 'lib-fints';
import { FinTSClient, FinTSConfig, Message, Mt940Parser } from 'lib-fints';
import { frameSummary } from '../src/banking/fints/failure-stage';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, lastDayWindow, privateCanary } from '../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../src/banking/fints/ing-reader';
import { ingFinTsUrl } from '../src/banking/fints/ing-transport';
import type { FailureReason, ReadResult, ReadWindow } from '../src/banking/fints/types';
import { describeDiagnostic } from '../src/live-check/diagnostic-trace';
import { expectSafeDiagnostic } from './fixtures/reason-privacy';

const incomplete = (reason: FailureReason) => ({ kind: 'incomplete', reason }) as const;
const bookedBalance = { kind: 'booked', amountMinor: 8000n, currency: 'EUR', observedAt: '2026-02-01T12:34:56.000Z' } as const;
const purchase = {
  entryStatus: 'booked',
  amountMinor: -1234n,
  currency: 'EUR',
  bookingDate: '2026-01-06',
  valueDate: '2026-01-07',
} as const;
const refund = { entryStatus: 'booked', amountMinor: 1n, currency: 'EUR', bookingDate: '2026-01-29', valueDate: '2026-01-30' } as const;
const formats = ['mt940', 'camt'] as const;
type Format = (typeof formats)[number];

function complete(result: ReadResult): asserts result is Extract<ReadResult, { kind: 'complete' }> {
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') throw new Error('Synthetic ING read did not complete');
}

function updateLength(wire: string): string {
  return wire.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(wire.length).padStart(12, '0')}`);
}

function editFirstBinaryInto(wire: string, change: (payload: string) => readonly string[]): string {
  const prefix = /@(\d+)@/.exec(wire);
  if (!prefix) throw new Error('Fixture reply is missing its booked payload');
  const start = prefix.index + prefix[0].length;
  const end = start + Number(prefix[1]);
  const binaries = change(wire.slice(start, end)).map((payload) => `@${payload.length}@${payload}`);
  return updateLength(`${wire.slice(0, prefix.index)}${binaries.join(':')}${wire.slice(end)}`);
}

function editFirstBinary(wire: string, change: (payload: string) => string): string {
  return editFirstBinaryInto(wire, (payload) => [change(payload)]);
}

function replace(wire: string, search: string | RegExp, replacement: string): string {
  const edited = wire.replace(search, replacement);
  if (edited === wire) throw new Error('Fixture mutation did not change data');
  return edited;
}

async function editReplies(
  format: Format,
  scenario: 'initial' | 'repeat' | 'empty',
  edit: (response: string, continued: boolean) => string,
  window = fakeWindow,
  clock = fakeNow,
) {
  const bank = fakeIngBank(scenario, format, window);
  let edited = 0;
  let editFailure: Error | undefined;
  const result = await createIngReader(
    fakeIng,
    async (url, request) => {
      const response = await bank.exchange(url, request);
      try {
        const changed = edit(response, request.includes('PAGE?+2'));
        if (changed !== response) edited++;
        return changed;
      } catch (error) {
        editFailure = new Error('Fixture response edit failed', { cause: error });
        throw editFailure;
      }
    },
    clock,
  )(window);
  if (editFailure) throw editFailure;
  expect(edited).toBeGreaterThan(0);
  if (result.kind !== 'complete') expectSafeDiagnostic(result);
  return result;
}

function editStatement(
  format: Format,
  scenario: 'initial' | 'repeat' | 'empty',
  change: (payload: string, continued: boolean) => string,
  window = fakeWindow,
) {
  return editReplies(
    format,
    scenario,
    (response, continued) =>
      /'HI(?:KAZ|CAZ):/.test(response) ? editFirstBinary(response, (payload) => change(payload, continued)) : response,
    window,
  );
}

function readMt940Date(from: string, to: string, valueDate: string, bookingMonthDay: string, today: string) {
  const window: ReadWindow = { ...fakeWindow, from, to };
  const shortValue = valueDate.slice(2).replaceAll('-', '');
  const shortTo = to.slice(2).replaceAll('-', '');
  return editReplies(
    'mt940',
    'empty',
    (response) => {
      if (response.includes("'HISAL:") && to !== '2026-02-01') {
        return updateLength(replace(response, 'C:80,00:EUR:20260201', `C:80,00:EUR:${to.replaceAll('-', '')}`));
      }
      return response.includes("'HIKAZ:")
        ? editFirstBinary(response, (payload) =>
            replace(
              payload,
              `:62F:C${shortTo}EUR100,00`,
              `:61:${shortValue}${bookingMonthDay}D12,34NMSCNONREF\r\n:62F:C${shortTo}EUR87,66`,
            ),
          )
        : response;
    },
    window,
    () => new Date(`${today}T12:00:00Z`),
  );
}

test.each([
  ['2026-01-31', '2026-02-01', '2026-01-31', '0201', '2026-02-01', '2026-02-02'],
  ['2026-01-31', '2026-02-01', '2026-02-01', '0131', '2026-01-31', '2026-02-02'],
  ['2025-12-31', '2026-01-01', '2025-12-31', '0101', '2026-01-01', '2026-01-02'],
  ['2025-12-31', '2026-01-01', '2026-01-01', '1231', '2025-12-31', '2026-01-02'],
  ['2028-02-01', '2028-03-01', '2028-02-28', '0229', '2028-02-29', '2028-03-02'],
] as const)(
  'resolves MT940 booking in %s through %s, keeping value date %s and MMDD %s',
  async (from, to, valueDate, monthDay, bookingDate, today) => {
    const result = await readMt940Date(from, to, valueDate, monthDay, today);
    complete(result);
    expect(result.bookings).toEqual([{ bookingDate, valueDate, entryStatus: 'booked', currency: 'EUR', amountMinor: -1234n }]);
  },
);

test.each([
  ['2026-01-07', '2026-01-31', '2026-01-07', '0106', '2026-02-01', 'bookingOutsideWindow'],
  ['2028-02-28', '2028-03-01', '2028-03-01', '0230', '2028-03-02', 'bookingInvalid'],
] as const)(
  'rejects MT940 dates without one valid booking in %s through %s (value %s, MMDD %s)',
  async (from, to, valueDate, monthDay, today, reason) => {
    expectSafeDiagnostic(await readMt940Date(from, to, valueDate, monthDay, today)).toEqual(incomplete(reason));
  },
);

const shop = { ...purchase, description: 'Fixture shop' };
const credit = { ...refund, description: 'Fixture refund' };

type StatementBalance = readonly [amount: string, debit: boolean, day: string];
const firstDebit = { open: ['10.00', false, '2025-12-31'], close: ['2.34', true, '2026-01-06'], debit: ['12.34', '2026-01-06'] } as const;
const secondDebit = { open: ['2.34', true, '2026-01-06'], close: ['12.34', true, '2026-01-31'], debit: ['10.00', '2026-01-31'] } as const;

function mt940Statement(number: string, { open, close, debit }: typeof firstDebit | typeof secondDebit) {
  const short = (day: string) => day.slice(2).replaceAll('-', '');
  const balance = ([amount, isDebit, day]: StatementBalance) => `${isDebit ? 'D' : 'C'}${short(day)}EUR${amount.replace('.', ',')}`;
  return [
    ':20:STARTUMS',
    ':25:50010517/0000000042',
    `:28C:${number}`,
    `:60F:${balance(open)}`,
    `:61:${short(debit[1])}${short(debit[1]).slice(2)}D${debit[0].replace('.', ',')}NMSCNONREF`,
    `:62F:${balance(close)}`,
    '-',
  ];
}

function camtStatement(id: string, sequence: number, { open, close, debit }: typeof firstDebit | typeof secondDebit) {
  const balance = (type: string, [amount, isDebit, day]: StatementBalance) =>
    `<Bal><Tp><CdOrPrtry><Cd>${type}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt>` +
    `<CdtDbtInd>${isDebit ? 'DBIT' : 'CRDT'}</CdtDbtInd><Dt><Dt>${day}</Dt></Dt></Bal>`;
  return (
    `<Rpt><Id>${id}</Id><RptPgntn><PgNb>1</PgNb><LastPgInd>true</LastPgInd></RptPgntn><ElctrncSeqNb>${sequence}</ElctrncSeqNb>` +
    `<Acct><Id><IBAN>${fakeIng.iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>${balance('OPBD', open)}${balance('CLBD', close)}` +
    '<TxsSummry><TtlNtries><NbOfNtries>1</NbOfNtries></TtlNtries></TxsSummry>' +
    `<Ntry><Amt Ccy="EUR">${debit[0]}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>` +
    `<BookgDt><Dt>${debit[1]}</Dt></BookgDt><ValDt><Dt>${debit[1]}</Dt></ValDt></Ntry></Rpt>`
  );
}

function twoDebitStatements(format: Format, payload: string): readonly string[] {
  if (format === 'mt940')
    return [['', ...mt940Statement('00001/1', firstDebit), ...mt940Statement('00002/1', secondDebit), ''].join('\r\n')];
  const report = /<Rpt>.*<\/Rpt>/s;
  return [
    replace(payload, report, camtStatement('First archive', 1, firstDebit)),
    replace(payload, report, camtStatement('Next archive', 2, secondDebit)),
  ];
}

for (const format of formats) {
  test(`${format}: follows 3040 and retains both twins and the one-cent refund on repeat`, async () => {
    const order = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
    async function read(scenario: 'initial' | 'repeat', session?: string) {
      const bank = fakeIngBank(scenario, format);
      const statementHeaders: Array<{ dialogId: string; msgNr: number }> = [];
      const result = await createIngReader(
        fakeIng,
        async (url, wire) => {
          const request = Message.decode(wire);
          const header = request.findSegment<Segment & { dialogId: string; msgNr: number }>('HNHBK');
          if (header && request.findSegment(order)) statementHeaders.push({ dialogId: header.dialogId, msgNr: header.msgNr });
          return bank.exchange(url, wire);
        },
        fakeNow,
      )(fakeWindow, session);
      complete(result);
      const dialogId = statementHeaders[0]?.dialogId;
      if (!dialogId || dialogId === '0') throw new Error('Statement requests did not use an open ING dialog');
      expect(statementHeaders).toEqual([
        { dialogId, msgNr: 2 },
        { dialogId, msgNr: 3 },
      ]);
      return result;
    }
    const first = await read('initial');
    expect(first.bookings).toEqual([shop, shop]);
    expect(first.balance).toEqual(bookedBalance);
    expect(first.session).not.toContain(privateCanary);
    const repeat = await read('repeat', first.session);
    expect(repeat.bookings).toEqual([shop, shop, credit]);
    expect(repeat.balance).toEqual(bookedBalance);
  });

  test(`${format}: accepts an empty or historical statement with a newer booked balance`, async () => {
    const empty = await createIngReader(fakeIng, fakeIngBank('empty', format).exchange, fakeNow)(fakeWindow);
    complete(empty);
    expect(empty.bookings).toEqual([]);
    expect(empty.balance).toEqual(bookedBalance);
    const window = { ...fakeWindow, to: '2026-01-28' };
    const bank = fakeIngBank('repeat', format, window);
    let sawHistoricalClosing = false;
    const historical = await createIngReader(
      fakeIng,
      async (url, request) => {
        const response = await bank.exchange(url, request);
        if (request.includes('PAGE?+2')) {
          sawHistoricalClosing = response.includes(format === 'mt940' ? ':62F:C260128EUR75,32' : '>75.32</Amt>');
        }
        return response;
      },
      fakeNow,
    )(window);
    expect(sawHistoricalClosing).toBe(true);
    complete(historical);
    expect(historical.bookings).toEqual([shop, shop]);
    expect(historical.balance).toEqual(bookedBalance);
    expect(historical.closingBalance).toEqual({ day: '2026-01-28', amountMinor: 7532n, currency: 'EUR' });
  });

  test(`${format}: an empty period returns its closing balance`, async () => {
    const empty = await createIngReader(fakeIng, fakeIngBank('empty', format).exchange, fakeNow)(fakeWindow);
    complete(empty);
    expect(empty.closingBalance).toEqual({ day: fakeWindow.to, amountMinor: 10000n, currency: 'EUR' });
  });

  test(`${format}: returns the last statement's closing balance for ${format === 'mt940' ? 'HKKAZ' : 'HKCAZ'}`, async () => {
    const result = await editReplies(format, 'empty', (response) =>
      /'HI(?:KAZ|CAZ):/.test(response) ? editFirstBinaryInto(response, (payload) => twoDebitStatements(format, payload)) : response,
    );
    complete(result);
    expect(result.bookings.map(({ bookingDate, amountMinor }) => [bookingDate, amountMinor])).toEqual([
      ['2026-01-06', -1234n],
      ['2026-01-31', -1000n],
    ]);
    expect(result.closingBalance).toEqual({ day: fakeWindow.to, amountMinor: -1234n, currency: 'EUR' });
  });

  const continuationMutations =
    format === 'mt940'
      ? ([
          ['wrong carry', 'statementUnbalanced', (page: string) => replace(replace(page, 'EUR87,66', 'EUR87,67'), 'EUR75,32', 'EUR75,33')],
          ['wrong page number', 'statementSequenceBroken', (page: string) => replace(page, ':28C:00001/2', ':28C:00001/3')],
          ['not marked final', 'statementSequenceBroken', (page: string) => replace(page, ':62F:', ':62M:')],
        ] as const)
      : ([
          [
            'wrong carry',
            'statementUnbalanced',
            (page: string) => replace(replace(page, '>87.66</Amt>', '>87.67</Amt>'), '>75.32</Amt>', '>75.33</Amt>'),
          ],
          ['wrong page number', 'statementSequenceBroken', (page: string) => replace(page, '<PgNb>2</PgNb>', '<PgNb>3</PgNb>')],
          ['not marked final', 'statementSequenceBroken', (page: string) => replace(page, '<LastPgInd>true', '<LastPgInd>false')],
        ] as const);
  test.each(continuationMutations)(`${format}: rejects an individually balanced continuation with %s`, async (_name, reason, mutate) => {
    const result = await editStatement(format, 'initial', (payload, continued) => (continued ? mutate(payload) : payload), {
      ...fakeWindow,
      to: '2026-01-30',
    });
    expectSafeDiagnostic(result).toEqual(incomplete(reason));
  });

  test(`${format}: reconciles consecutive periods but not a gap with matching balances`, async () => {
    const read = (gap: boolean) =>
      editStatement(format, 'repeat', (payload, continued) => {
        if (format === 'mt940') {
          if (!continued) return replace(payload, ':62M:', ':62F:');
          const renumbered = replace(replace(payload, ':28C:00002/1', ':28C:00003/1'), ':28C:00001/2', ':28C:00002/1');
          const nextPeriod = replace(renumbered, ':20:Example archive', ':20:Next archive').replaceAll(
            'C260106EUR75,32',
            'C260108EUR75,32',
          );
          return replace(replace(nextPeriod, ':60M:C260106', gap ? ':60F:C260107' : ':60F:C260106'), '2601070106D', '2601070108D');
        }
        if (!continued) return replace(payload, '<LastPgInd>false', '<LastPgInd>true');
        const nextPeriod = replace(
          replace(replace(payload, '<Id>Archive/fixture</Id>', '<Id>Next archive</Id>'), '<PgNb>2</PgNb>', '<PgNb>1</PgNb>'),
          '<ElctrncSeqNb>1</ElctrncSeqNb>',
          '<ElctrncSeqNb>2</ElctrncSeqNb>',
        );
        const opening = gap ? replace(nextPeriod, '<Dt><Dt>2026-01-06</Dt>', '<Dt><Dt>2026-01-07</Dt>') : nextPeriod;
        return replace(opening, '<BookgDt><Dt>2026-01-06', '<BookgDt><Dt>2026-01-08');
      });
    const consecutive = await read(false);
    complete(consecutive);
    expect(consecutive.bookings).toEqual([shop, { ...shop, bookingDate: '2026-01-08' }, credit]);
    expect(consecutive.balance).toEqual(bookedBalance);
    expectSafeDiagnostic(await read(true)).toEqual(incomplete('statementSequenceBroken'));
  });

  test(`${format}: refuses a booking repeated in the next period`, async () => {
    const result = await editStatement(format, 'repeat', (payload, continued) => {
      if (format === 'mt940') {
        if (!continued) return replace(payload, ':62M:', ':62F:');
        const renumbered = replace(replace(payload, ':28C:00002/1', ':28C:00003/1'), ':28C:00001/2', ':28C:00002/1');
        return replace(replace(renumbered, ':20:Example archive', ':20:Next archive'), ':60M:C260106', ':60F:C260106');
      }
      if (!continued) return replace(payload, '<LastPgInd>false', '<LastPgInd>true');
      return replace(
        replace(replace(payload, '<Id>Archive/fixture</Id>', '<Id>Next archive</Id>'), '<PgNb>2</PgNb>', '<PgNb>1</PgNb>'),
        '<ElctrncSeqNb>1</ElctrncSeqNb>',
        '<ElctrncSeqNb>2</ElctrncSeqNb>',
      );
    });
    expectSafeDiagnostic(result).toEqual(incomplete('statementSequenceBroken'));
  });

  test.each([
    ['90071992547409.91', '90071992547509.91', '90071992547509.90', -9007199254740991n],
    ['900719925474099.93', '900719925474199.93', '900719925474199.92', -90071992547409993n],
  ] as const)(
    `${format}: preserves exact debit %s and rejects a one-cent contradiction`,
    async (debit, opening, wrongOpening, expected) => {
      const read = (openingText: string) =>
        editStatement(format, 'empty', (payload) => {
          if (format === 'mt940') {
            return replace(
              replace(payload, ':60F:C251231EUR100,00', `:60F:C251231EUR${openingText.replace('.', ',')}`),
              ':62F:',
              `:61:2601070106D${debit.replace('.', ',')}NMSCNONREF\r\n:62F:`,
            );
          }
          return replace(
            replace(replace(payload, '>100.00</Amt>', `>${openingText}</Amt>`), '<NbOfNtries>0', '<NbOfNtries>1'),
            '</Rpt>',
            `<Ntry><Amt Ccy="EUR">${debit}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>` +
              '<BookgDt><Dt>2026-01-06</Dt></BookgDt><ValDt><Dt>2026-01-07</Dt></ValDt></Ntry></Rpt>',
          );
        });
      const exact = await read(opening);
      complete(exact);
      expect(exact.bookings.map((booking) => booking.amountMinor)).toEqual([expected]);
      expect(exact.balance).toEqual(bookedBalance);
      expectSafeDiagnostic(await read(wrongOpening)).toEqual(incomplete('statementUnbalanced'));
    },
  );
}

test.each([
  ['missing 3040 mark', 'statementSequenceBroken', '3040::More'],
  ['unrecognized warning', 'unexpectedBankAnswer', '3010::No rows'],
] as const)('rejects an incomplete page: %s', async (_name, reason, replacement) => {
  expect(
    await editReplies('mt940', 'initial', (response) =>
      response.includes('3040::More:PAGE?+2') ? updateLength(replace(response, '3040::More:PAGE?+2', replacement)) : response,
    ),
  ).toEqual(incomplete(reason));
});

test.each([
  ['dropped booking', 'statementUnbalanced', /:61:[\s\S]*?(?=:62M:)/, ''],
  ['garbled booking tag', 'unexpectedError', ':61:', ':67:'],
  ['altered booking sign', 'statementUnbalanced', '0106D12,34', '0106C12,34'],
  ['wrong statement account', 'statementAccountMismatch', ':25:50010517/0000000042', ':25:50010517/0000000041'],
  ['wrong funds code', 'bookingInvalid', '0106D12,34', '0106DZ12,34'],
  ['missing booked opening', 'unexpectedError', /:60F:[^\r\n]+\r\n/, ''],
  ['missing booked closing', 'unexpectedError', /:62M:[^\r\n]+\r\n/, ''],
  ['unrecognized net-zero booking', 'unexpectedError', ':62M:', ':67:2601070106D0,00NMSCNONREF\r\n:62M:'],
] as const)('MT940 rejects %s', async (_name, reason, search, replacement) => {
  const result = await editStatement('mt940', 'initial', (payload, continued) =>
    continued ? payload : replace(payload, search, replacement),
  );
  expectSafeDiagnostic(result).toEqual(incomplete(reason));
});

test.each([
  ['booking to booked balance mismatch', 'statementUnbalanced', '>12.34</Amt>', '>12.35</Amt>'],
  ['wrong report account', 'statementAccountMismatch', `<IBAN>${fakeIng.iban}</IBAN>`, '<IBAN>DE43500105170000000041</IBAN>'],
  ['available closing instead of booked', 'unexpectedError', '<Cd>CLBD</Cd>', '<Cd>CLAV</Cd>'],
  ['duplicate booked type', 'unexpectedError', '<Cd>CLBD</Cd>', '<Cd>OPBD</Cd>'],
  ['missing booked opening', 'unexpectedError', /<Bal>.*?<\/Bal>/, ''],
  ['missing booked date', 'unexpectedError', '<Dt><Dt>2025-12-31</Dt></Dt>', ''],
  ['invalid booked date', 'statementUnbalanced', '<Dt>2025-12-31</Dt>', '<Dt>2025-12-32</Dt>'],
  ['invalid booked sign', 'unexpectedError', '<CdtDbtInd>CRDT</CdtDbtInd>', '<CdtDbtInd>unknown</CdtDbtInd>'],
  ['invalid booked currency', 'unexpectedError', 'Ccy="EUR">100.00', 'Ccy="USD">100.00'],
  ['report entry count mismatch despite matching sums', 'unexpectedError', '<NbOfNtries>1</NbOfNtries>', '<NbOfNtries>2</NbOfNtries>'],
] as const)('CAMT rejects %s', async (_name, reason, search, replacement) => {
  const result = await editStatement('camt', 'initial', (payload, continued) =>
    continued ? payload : replace(payload, search, replacement),
  );
  expectSafeDiagnostic(result).toEqual(incomplete(reason));
});

test('MT940 reconciles reversal of credit and reversal of debit with the EUR funds code', async () => {
  const result = await editStatement(
    'mt940',
    'empty',
    (payload) =>
      replace(
        payload,
        ':62F:C260130EUR100,00',
        ':61:2601070106RCR1,23NMSCNONREF\r\n:61:2601080107RDR3,57NMSCNONREF\r\n:62F:C260130EUR102,34',
      ),
    { ...fakeWindow, to: '2026-01-30' },
  );
  complete(result);
  expect(result.bookings.map((booking) => booking.amountMinor)).toEqual([-123n, 357n]);
});

test.each([
  ['MT940 missing booking date', 'bookingInvalid', 'mt940', ':61:2601070106D', ':61:260107D'],
  ['MT940 malformed value date', 'unexpectedError', 'mt940', ':61:2601070106D', ':61:2602310106D'],
  ['MT940 unsupported currency', 'statementUnbalanced', 'mt940', 'EUR100,00', 'CAD100,00'],
  ['CAMT pending entry', 'unexpectedError', 'camt', '<Cd>BOOK</Cd>', '<Cd>PDNG</Cd>'],
  ['CAMT missing value date', 'unexpectedError', 'camt', '<ValDt><Dt>2026-01-07</Dt></ValDt>', ''],
  ['CAMT missing currency', 'unexpectedError', 'camt', '<Amt Ccy="EUR">12.34', '<Amt>12.34'],
  ['CAMT fraction beyond EUR scale', 'bookingInvalid', 'camt', '>12.34</Amt>', '>12.345</Amt>'],
] as const)('rejects rather than normalizes invalid data: %s', async (_name, reason, format, search, replacement) => {
  const result = await editStatement(format, 'initial', (payload, continued) =>
    continued ? payload : replace(payload, search, replacement),
  );
  expectSafeDiagnostic(result).toEqual(incomplete(reason));
});

test.each([
  ['invalid booked observation date', 'replyMalformed', 'C:80,00:EUR:20260201', 'C:80,00:EUR:20260132'],
  ['mismatched booked balance currency', 'balanceInvalid', 'C:80,00:EUR:', 'C:80,00:CAD:'],
  ['malformed booked amount', 'replyMalformed', 'C:80,00:EUR:', 'C:80,00x:EUR:'],
] as const)('does not substitute a noted balance when the booked balance is invalid: %s', async (_name, reason, search, replacement) => {
  expect(
    await editReplies('mt940', 'empty', (response) =>
      response.includes("'HISAL:") ? updateLength(replace(response, search, replacement)) : response,
    ),
  ).toEqual({ kind: 'failed', authRejected: false, reason });
});

test.each(formats)('%s: interruption throws on the continuation exchange, not the first page', async (format) => {
  const bank = fakeIngBank('interrupted', format);
  let interrupted = false;
  const result = await createIngReader(
    fakeIng,
    async (url, request) => {
      try {
        return await bank.exchange(url, request);
      } catch (error) {
        interrupted = request.includes('PAGE?+2');
        throw error;
      }
    },
    fakeNow,
  )(fakeWindow);
  expectSafeDiagnostic(result).toEqual(incomplete('transportFailed'));
  expect(interrupted).toBe(true);
  expect(bank.seen.at(-1)).toBe(format === 'mt940' ? 'HKKAZ:next' : 'HKCAZ:next');
});

test.each(formats)('%s: a malformed continuation returns a payload but no complete batch', async (format) => {
  const bank = fakeIngBank('malformed', format);
  let payloadReturned = false;
  const result = await createIngReader(
    fakeIng,
    async (url, request) => {
      const response = await bank.exchange(url, request);
      if (request.includes('PAGE?+2')) payloadReturned = /'HI(?:KAZ|CAZ):/.test(response);
      return response;
    },
    fakeNow,
  )(fakeWindow);
  expectSafeDiagnostic(result).toEqual(incomplete('unexpectedError'));
  expect(payloadReturned).toBe(true);
  expect(bank.seen.at(-1)).toBe(format === 'mt940' ? 'HKKAZ:next' : 'HKCAZ:next');
});

test('classifies approval, stopped pages, parser errors and auth rejection with no raw output or SDK logging', () => {
  const bankFile = new URL('../src/banking/fints/fake-ing-bank.ts', import.meta.url).pathname;
  const readerFile = new URL('../src/banking/fints/ing-reader.ts', import.meta.url).pathname;
  const script = `
    import { fakeIng, fakeIngBank, fakeNow, fakeWindow, privateCanary } from ${JSON.stringify(bankFile)};
    import { createIngReader } from ${JSON.stringify(readerFile)};
    import { CustomerMessage, HttpClient } from 'lib-fints';
    for (const [scenario, format] of [['challenge', 'mt940'], ['interrupted', 'mt940'], ['malformed', 'mt940'], ['rejected', 'mt940'], ['malformed', 'camt']]) {
      const result = await createIngReader(fakeIng, fakeIngBank(scenario, format).exchange, fakeNow)(fakeWindow);
      console.log(JSON.stringify(result.kind === 'complete' ? { kind: result.kind } : result));
    }
    const message = new CustomerMessage();
    message.addSegment({ header: { segId: 'HKSYN', segNr: 0, version: 3 }, mode: 0 });
    const client = new HttpClient('https://synthetic-bank.invalid/fints', true, true, async () => {
      throw new Error(privateCanary);
    });
    try { await client.sendMessage(message); } catch (error) { console.log(error.message); }
    try { await new HttpClient('https://synthetic-bank.invalid/fints').sendMessage(message); }
    catch (error) { console.log(error.message); }
  `;
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, '--no-env-file', '-e', script], {
    env: { TZ: 'Pacific/Kiritimati' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(exitCode).toBe(0);
  expect(stderr.length).toBe(0);
  const output = stdout.toString();
  for (const sensitive of [fakeIng.pin, fakeIng.iban, fakeIng.userId, privateCanary]) expect(output.includes(sensitive)).toBe(false);
  expect(output.trim().split('\n')).toEqual([
    '{"kind":"actionRequired","reason":"approvalRequired"}',
    '{"kind":"incomplete","reason":"transportFailed"}',
    '{"kind":"incomplete","reason":"unexpectedError"}',
    '{"kind":"failed","authRejected":true,"reason":"loginRejected"}',
    '{"kind":"incomplete","reason":"unexpectedError"}',
    'FinTS exchange failed',
    'FinTS transport must be injected',
  ]);
});

test('MT940: reads the standard layout of the simulated bank with the same bookings', async () => {
  const bank = fakeIngBank('repeat');
  const payloads: string[] = [];
  const result = await createIngReader(
    fakeIng,
    async (url, request) => {
      const response = await bank.exchange(url, request);
      if (!response.includes("'HIKAZ:")) return response;
      return editFirstBinary(response, (payload) => {
        payloads.push(payload);
        return payload;
      });
    },
    fakeNow,
  )(fakeWindow);
  expect(result).toMatchObject({ kind: 'complete', bookings: [shop, shop, credit] });
  expect(payloads.map((payload) => payload.split('\r\n').filter((line) => line.startsWith(':20:')).length)).toEqual([1, 2]);
  expect(payloads.map((payload) => payload.startsWith('\r\n:20:'))).toEqual([true, true]);
  expect(payloads.map((payload) => payload.split('\r\n-\r\n\r\n:20:').length - 1)).toEqual([0, 1]);
  for (const payload of payloads) {
    expect(payload).toMatch(/:61:[^\r\n]+\r\n\/OCMT\/[^\r\n]+\r\n:86:/);
    expect(payload).toMatch(/:86:[^\r\n]+\r\n\?21SVWZ\+Fixture shop\r\n\?32/);
  }
});

const strictEntry = [':61:2601070106D12,34NMSCNONREF', ':86:106?00Kartenzahlung?20EREF+NOTPROVIDED', '?21SVWZ+Fixture shop'];
const strictReport = (entries: readonly string[] = strictEntry, extra: readonly string[] = [], number = '00001/1') => [
  ':20:Example archive',
  ':25:50010517/0000000042',
  `:28C:${number}`,
  ':60F:C251231EUR100,00',
  ...entries,
  ':62F:C260131EUR87,66',
  ...extra,
  '-',
];
const strictParse = (lines: readonly string[], end = '\r\n') => new Mt940Parser(lines.join('\r\n') + end, true).parse();

test('strict MT940 joins a multi-line description into one entry', () => {
  const [statement] = strictParse(strictReport([...strictEntry, '?32Fixture merchant']));
  expect(statement?.transactions).toHaveLength(1);
  expect(statement?.transactions[0]).toMatchObject({
    bookingText: 'Kartenzahlung',
    e2eReference: 'NOTPROVIDED',
    purpose: 'Fixture shop',
    remoteName: 'Fixture merchant',
  });
});

test.each([
  ['with a description', [':61:2601070106D12,34NMSCNONREF', '/OCMT/EUR12,34/', ...strictEntry.slice(1)], 'Fixture shop'],
  ['without a description', [':61:2601070106D12,34NMSCNONREF//BANKREF', '/OCMT/EUR12,34/'], undefined],
] as const)('strict MT940 accepts a supplementary entry line %s', (_name, entries, purpose) => {
  const [statement] = strictParse(strictReport(entries));
  expect(statement?.transactions).toHaveLength(1);
  expect(statement?.transactions[0]?.additionalInformation).toBe('/OCMT/EUR12,34/');
  expect(statement?.transactions[0]?.purpose).toBe(purpose);
});

test('strict MT940 accepts several statements in one portion', () => {
  const credit = [':61:2601300129C0,01NMSCNONREF', ':86:166?20SVWZ+Fixture refund'];
  const statements = strictParse([
    ...strictReport(),
    ...strictReport([...strictEntry, ...credit], [], '00002/1'),
    ...strictReport([], [], '00003/1'),
  ]);
  expect(statements.map((statement) => statement.transactions.length)).toEqual([1, 2, 0]);
  expect(statements.map((statement) => statement.number)).toEqual(['00001/1', '00002/1', '00003/1']);
});

const twoEntries = [...strictEntry, ...strictEntry];

test.each([
  ['a leading empty line', ['', ...strictReport()], '\r\n', [1]],
  ['several leading empty lines', ['', '', '', ...strictReport()], '\r\n', [1]],
  ['an empty line between statements', [...strictReport(), '', ...strictReport(twoEntries, [], '00002/1')], '\r\n', [1, 2]],
  [
    'empty lines before, between and after statements',
    ['', ...strictReport([]), '', '', ...strictReport(twoEntries, [], '00002/1'), '', ...strictReport(strictEntry, [], '00003/1'), ''],
    '\r\n',
    [0, 2, 1],
  ],
  ['an empty line after the last terminator', strictReport(), '\r\n\r\n', [1]],
  ['empty lines after the last terminator without a final line break', [...strictReport(twoEntries), '', ''], '', [2]],
] as const)('strict MT940 accepts %s', (_name, lines, end, counts) => {
  const input = lines.join('\r\n') + end;
  expect(new Mt940Parser(input, true).parse().map((statement) => statement.transactions.length)).toEqual([...counts]);
  expect(new Mt940Parser(input).parse().map((statement) => statement.transactions.length)).toEqual([...counts]);
});

test.each([true, false])('MT940 with strict=%p accepts the optional statement fields without changing the entries', (strict) => {
  const report = strictReport(strictEntry, [
    ':64:C260131EUR87,66',
    ':65:C260201EUR87,66',
    ':65:C260202EUR87,66',
    ':86:Statement note',
    'continued note',
  ]);
  const lines = [report[0] ?? '', ':21:NONREF', ...report.slice(1)];
  const [statement] = new Mt940Parser(`${lines.join('\r\n')}\r\n`, strict).parse();
  expect(statement?.relatedReference).toBe('NONREF');
  expect(statement?.availableBalance?.amountText).toBe('87.66');
  expect(statement?.forwardBalances?.map((balance) => balance.dateText)).toEqual(['2026-02-01', '2026-02-02']);
  expect(statement?.transactions).toHaveLength(1);
  expect(statement?.transactions[0]).toMatchObject({ transactionCode: '106', purpose: 'Fixture shop' });
});

const strictRejections = [
  ['a stray field between entries', strictReport([...strictEntry, ':67:2601070106D0,00NMSCNONREF', ...strictEntry])],
  ['a stray line after the closing balance', strictReport(strictEntry, ['stray'])],
  ['a blank line', strictReport([...strictEntry, ''])],
  ['a second supplementary entry line', strictReport([strictEntry[0] ?? '', '/OCMT/EUR12,34/', 'stray', ...strictEntry.slice(1)])],
  ['a description before any entry', strictReport(strictEntry.slice(1))],
  ['a second entry description', strictReport([...strictEntry, ':86:999?20Second'])],
  ['a terminator inside the entries', strictReport([...strictEntry, '-'])],
  ['a missing terminator', strictReport().slice(0, -1)],
  ['an entry after the terminator', [...strictReport(), ...strictEntry]],
  ['a missing opening balance', strictReport().filter((line) => !line.startsWith(':60F:'))],
  ['a missing closing balance', strictReport().filter((line) => !line.startsWith(':62F:'))],
  ['a missing statement number', strictReport().filter((line) => !line.startsWith(':28C:'))],
  ['an entry the tokenizer cannot fully read', strictReport([':61:2601070106D12,34NMSCNONREF/X', ...strictEntry.slice(1)])],
] as const;

test.each(strictRejections)('strict MT940 rejects %s', (_name, lines) => {
  expect(() => strictParse(lines)).toThrow(SyntaxError);
  expect(() => new Mt940Parser(`${lines.join('\r\n')}\r\n`).parse()).not.toThrow();
});

test.each([
  ['a statement number without a page', '00001', ''],
  ['a statement number with a page', '00001/1', ''],
  ['a five-digit statement number without a page', '12345', '\r\n'],
  ['a statement number without a page', '1', '\r\n'],
] as const)('strict MT940 accepts %s %s, ending with %j', (_name, number, end) => {
  const statements = strictParse([...strictReport(strictEntry, [], number), ...strictReport([], [], '00002')], end);
  expect(statements.map((statement) => [statement.number, statement.transactions.length])).toEqual([
    [number, 1],
    ['00002', 0],
  ]);
});

test.each([
  ['a statement number with six digits', strictReport(strictEntry, [], '123456'), '\r\n'],
  ['a statement page with six digits', strictReport(strictEntry, [], '00001/123456'), '\r\n'],
  ['a statement number with an empty page', strictReport(strictEntry, [], '00001/'), '\r\n'],
  ['a statement number with text', strictReport(strictEntry, [], '00001A'), ''],
  ['text after the last terminator', [...strictReport(), 'stray'], ''],
  ['a terminator followed by text', [...strictReport().slice(0, -1), '-stray'], ''],
] as const)('strict MT940 rejects %s', (_name, lines, end) => {
  expect(() => strictParse(lines, end)).toThrow(SyntaxError);
});

const frameFailure = (input: string) => {
  try {
    new Mt940Parser(input, true).parse();
  } catch (error) {
    return error;
  }
  throw new Error('Fixture MT940 portion passed the strict parser');
};
const frameLine = (input: string) =>
  describeDiagnostic(frameSummary(new Error('MT940 statement parsing failed', { cause: frameFailure(input) })));
const crlf = (lines: readonly string[], end = '\r\n') => lines.join('\r\n') + end;

test.each([
  [
    'a blank line between entries',
    crlf(strictReport([...strictEntry, '', ...strictEntry])),
    'mt940 statement=1 line=8 of=13 expected=closing kind=blank previous=text endings=crlf',
  ],
  [
    'a :NS: line after :86:',
    crlf(strictReport([strictEntry[0] ?? '', strictEntry[1] ?? '', `:NS:01${privateCanary}`])),
    'mt940 statement=1 line=7 of=9 expected=closing kind=colonText previous=:86: endings=crlf',
  ],
  [
    'a portion with LF-only endings',
    `${strictReport().join('\n')}\n`,
    'mt940 statement=1 line=1 of=1 expected=reference kind=:20: previous=none endings=lf',
  ],
  [
    'a portion with CR-only endings',
    `${strictReport().join('\r')}\r`,
    'mt940 statement=1 line=1 of=1 expected=reference kind=:20: previous=none endings=cr',
  ],
  [
    'a line feed inside a description',
    crlf(strictReport()).replace('\r\n?21', '\n?21'),
    'mt940 statement=1 line=6 of=8 expected=closing kind=:86: previous=:61: endings=mixed',
  ],
  [
    'a missing terminator before the next statement',
    crlf([...strictReport().slice(0, -1), ...strictReport([], [], '00002')]),
    'mt940 statement=1 line=9 of=14 expected=terminator kind=:20: previous=:62F: endings=crlf',
  ],
  [
    'a terminator followed by text',
    crlf([...strictReport().slice(0, -1), `-${privateCanary}`]),
    'mt940 statement=1 line=9 of=9 expected=terminator kind=dashText previous=:62F: endings=crlf',
  ],
  [
    'a text line after the terminator',
    crlf([...strictReport(), `stray ${privateCanary}`]),
    'mt940 statement=2 line=10 of=10 expected=reference kind=text previous=dash endings=crlf',
  ],
  [
    'a statement number with text',
    crlf(strictReport(strictEntry, [], `00001${privateCanary}`)),
    'mt940 statement=1 line=3 of=9 expected=sequence kind=:28C: previous=:25: endings=crlf',
  ],
  [
    'input ending before the opening balance',
    crlf(strictReport().slice(0, 3)),
    'mt940 statement=1 line=4 of=3 expected=end kind=none previous=:28C: endings=crlf',
  ],
  [
    'input without any line break',
    `:20:${privateCanary}`,
    'mt940 statement=1 line=2 of=1 expected=end kind=none previous=:20: endings=none',
  ],
  [
    'a wrapped description line that starts with a colon',
    crlf(strictReport([...strictEntry, `:Rechnung ${privateCanary}`])),
    'mt940 statement=1 line=8 of=10 expected=closing kind=colonText previous=text endings=crlf',
  ],
  [
    'a second text line after a supplementary entry line',
    crlf(strictReport([strictEntry[0] ?? '', '/OCMT/EUR12,34/', `stray ${privateCanary}`, ...strictEntry.slice(1)])),
    'mt940 statement=1 line=7 of=11 expected=closing kind=text previous=text endings=crlf',
  ],
  ['an empty portion', '', 'mt940 statement=1 line=1 of=0 expected=end kind=none previous=none endings=none'],
  [
    'an empty line before the closing balance',
    crlf(strictReport([...strictEntry, ''])),
    'mt940 statement=1 line=8 of=10 expected=closing kind=blank previous=text endings=crlf',
  ],
  [
    'an empty line after the reference',
    crlf(['', strictReport()[0] ?? '', '', ...strictReport().slice(1)]),
    'mt940 statement=1 line=3 of=11 expected=account kind=blank previous=:20: endings=crlf',
  ],
  [
    'an empty line before the terminator',
    crlf([...strictReport().slice(0, -1), '', '-']),
    'mt940 statement=1 line=9 of=10 expected=terminator kind=blank previous=:62F: endings=crlf',
  ],
  [
    'an empty line between entries of a statement after an empty separator',
    crlf(['', ...strictReport(), '', ...strictReport([...strictEntry, '', ...strictEntry], [], '00002/1')]),
    'mt940 statement=2 line=19 of=24 expected=closing kind=blank previous=text endings=crlf',
  ],
  [
    'a whitespace-only line before the reference',
    crlf([' ', ...strictReport()]),
    'mt940 statement=1 line=1 of=10 expected=reference kind=text previous=none endings=crlf',
  ],
  [
    'a whitespace-only line between statements',
    crlf([...strictReport(), '\t', ...strictReport()]),
    'mt940 statement=2 line=10 of=19 expected=reference kind=text previous=dash endings=crlf',
  ],
  [
    'text after an empty line after the terminator',
    crlf([...strictReport(), '', `stray ${privateCanary}`]),
    'mt940 statement=2 line=11 of=11 expected=reference kind=text previous=blank endings=crlf',
  ],
  ['a portion of one empty line', '\r\n', 'mt940 statement=1 line=2 of=1 expected=end kind=none previous=blank endings=crlf'],
  ['a portion of only empty lines', '\r\n\r\n\r\n', 'mt940 statement=1 line=4 of=3 expected=end kind=none previous=blank endings=crlf'],
  [
    'a stray field in the second statement',
    crlf([...strictReport(), ...strictReport([...strictEntry, `:67:${privateCanary}`])]),
    'mt940 statement=2 line=17 of=19 expected=closing kind=:67: previous=text endings=crlf',
  ],
] as const)('strict MT940 reports where the frame check failed after %s', (_name, input, line) => {
  const failure = frameFailure(input);
  expect(failure).toBeInstanceOf(SyntaxError);
  expect(['Invalid MT940 statement frame', 'Unexpected MT940 statement field']).toContain(failure instanceof Error ? failure.message : '');
  expect(frameLine(input)).toBe(line);
  const frame = failure instanceof Error && 'frame' in failure ? failure.frame : undefined;
  expect(Object.isFrozen(frame)).toBe(true);
  expect(Object.keys(frame ?? {}).sort()).toEqual(['endings', 'expected', 'kind', 'lines', 'line', 'previous', 'statement'].sort());
  expect(JSON.stringify(frame)).not.toContain(privateCanary);
  expect(line).not.toContain(privateCanary);
});

test.each(strictRejections)('strict MT940 names a frame position or none after %s', (_name, lines) => {
  const failure = frameFailure(crlf(lines));
  const framed = failure instanceof Error && 'frame' in failure;
  expect(framed).toBe(failure instanceof Error && failure.message !== 'Incomplete MT940 entry');
});

test.each([
  ['repeat', [shop, shop, credit]],
  ['empty', []],
] as const)('MT940: reads %s statements numbered without a page and without a final line break', async (scenario, bookings) => {
  const result = await editStatement('mt940', scenario, (payload, continued) => {
    const unpaged = continued || scenario === 'empty' ? replace(payload, /:28C:(\d+)\/1\r\n/g, ':28C:$1\r\n') : payload;
    return replace(unpaged, /\r\n$/, '');
  });
  complete(result);
  expect(result.bookings).toEqual(bookings);
});

test.each(strictRejections)('keeps the strict MT940 parser error as the cause after %s', async (_name, lines) => {
  const bank = fakeIngBank('initial');
  const exchange: FinTSTransport = async (url, request) => {
    const response = await bank.exchange(url, request);
    return response.includes("'HIKAZ:") ? editFirstBinary(response, () => `${lines.join('\r\n')}\r\n`) : response;
  };
  const client = new FinTSClient(
    FinTSConfig.forFirstTimeUse(fakeIng.productId, '1', ingFinTsUrl, '50010517', fakeIng.userId, fakeIng.pin),
    exchange,
  );
  await client.synchronize();
  const failure: unknown = await client.getAccountStatements('0000000042', new Date(fakeWindow.from), new Date(fakeWindow.to), false).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  expect(failure instanceof Error && failure.message).toBe('MT940 statement parsing failed');
  expect(failure instanceof Error && failure.cause).toBeInstanceOf(SyntaxError);
});

const dayReport = (reference: string, number: string, open: string, entries: readonly string[], close: string) => [
  `:20:${reference}`,
  ':25:50010517/0000000042',
  `:28C:${number}`,
  `:60F:C${open}`,
  ...entries,
  `:62F:C${close}`,
  '-',
];
const netZero = [':61:2601310131D12,34NMSCNONREF', ':61:2601310131C12,34NMSCNONREF'];
const readPortion = (lines: readonly string[], window: ReadWindow) =>
  editStatement('mt940', 'empty', () => `${lines.join('\r\n')}\r\n`, window);

test('MT940 refuses a repeated statement with a new reference within one portion', async () => {
  const report = dayReport('One-day report', '00001/1', '260131EUR100,00', netZero, '260131EUR100,00');
  const single = await readPortion(report, lastDayWindow);
  complete(single);
  expect(single.bookings.map((booking) => booking.amountMinor)).toEqual([-1234n, 1234n]);
  const repeated = await readPortion(
    [...report, ...dayReport('Other reference', '00001/1', '260131EUR100,00', netZero, '260131EUR100,00')],
    lastDayWindow,
  );
  expectSafeDiagnostic(repeated).toEqual(incomplete('statementSequenceBroken'));
});

test('MT940 refuses a repeated statement that spells the account as its IBAN within one portion', async () => {
  const report = dayReport('One-day report', '00001/1', '260131EUR100,00', netZero, '260131EUR100,00');
  const iban = report.map((line) => (line.startsWith(':25:') ? `:25:${fakeIng.iban}` : line));
  expectSafeDiagnostic(await readPortion([...report, ...iban], lastDayWindow)).toEqual(incomplete('statementSequenceBroken'));
  const alone = await readPortion(iban, lastDayWindow);
  complete(alone);
  expect(alone.bookings).toHaveLength(2);
});

test.each([
  ['a new reference', (payload: string) => replace(payload, ':20:One-day report', ':20:Second report')],
  ['the IBAN instead of the account number', (payload: string) => replace(payload, ':25:50010517/0000000042', `:25:${fakeIng.iban}`)],
  [
    'a new reference and the IBAN',
    (payload: string) =>
      replace(replace(payload, ':20:One-day report', ':20:Second report'), ':25:50010517/0000000042', `:25:${fakeIng.iban}`),
  ],
] as const)('MT940 refuses a repeated statement with %s in the next portion', async (_name, change) => {
  const bank = fakeIngBank('duplicate-report');
  let edited = false;
  const result = await createIngReader(
    fakeIng,
    async (url, request) => {
      const response = await bank.exchange(url, request);
      if (!request.includes('PAGE?+2')) return response;
      edited = true;
      return editFirstBinary(response, change);
    },
    fakeNow,
  )(lastDayWindow);
  expect(edited).toBe(true);
  expectSafeDiagnostic(result).toEqual(incomplete('statementSequenceBroken'));
});

test.each(['Example archive', 'Next archive'])(
  'MT940 accepts consecutive days that repeat the statement number, the second with reference %s',
  async (reference) => {
    const window = { ...fakeWindow, from: '2026-01-30' };
    const first = dayReport('Example archive', '00001/1', '260130EUR100,00', [':61:2601300130D12,34NMSCNONREF'], '260130EUR87,66');
    const second = dayReport(reference, '00001/1', '260130EUR87,66', [':61:2601310131D12,34NMSCNONREF'], '260131EUR75,32');
    const result = await readPortion([...first, ...second], window);
    complete(result);
    expect(result.bookings.map(({ bookingDate, amountMinor }) => [bookingDate, amountMinor])).toEqual([
      ['2026-01-30', -1234n],
      ['2026-01-31', -1234n],
    ]);
  },
);

test('MT940 keeps identical purchases within one statement', async () => {
  const purchase = ':61:2601310131D12,34NMSCNONREF';
  const result = await readPortion(
    dayReport('One-day report', '00001/1', '260131EUR100,00', [purchase, purchase], '260131EUR75,32'),
    lastDayWindow,
  );
  complete(result);
  expect(result.bookings.map(({ bookingDate, amountMinor }) => [bookingDate, amountMinor])).toEqual([
    ['2026-01-31', -1234n],
    ['2026-01-31', -1234n],
  ]);
});

const pair = (day: string, text: string) => [
  `:61:2601${day}01${day}D12,34NMSCNONREF`,
  `:86:106?20${text}`,
  `:61:2601${day}01${day}C12,34NMSCNONREF`,
  `:86:166?20${text}`,
];
const replayWindow = { ...fakeWindow, from: '2026-01-30' };

test.each([
  ['a new statement number', '00002/1', 'Fixture shop'],
  ['a repeated statement number', '00001/1', 'Fixture shop'],
  ['a changed description', '00002/1', 'Changed text'],
] as const)('MT940 refuses a day pair replayed in the next daily statement with %s', async (_name, number, text) => {
  const first = dayReport('STARTUMS', '00001/1', '260129EUR100,00', pair('30', 'Fixture shop'), '260130EUR100,00');
  const alone = await readPortion([...first, ...dayReport('STARTUMS', number, '260130EUR100,00', [], '260131EUR100,00')], replayWindow);
  complete(alone);
  expect(alone.bookings).toHaveLength(2);
  const replay = dayReport('STARTUMS', number, '260130EUR100,00', pair('30', text), '260131EUR100,00');
  expectSafeDiagnostic(await readPortion([...first, ...replay], replayWindow)).toEqual(incomplete('statementSequenceBroken'));
});

test.each([
  ['booking dates', ':61:2601310131D12,34NMSCNONREF', ['2026-01-31', '2026-01-31', -1234n]],
  ['value dates', ':61:2601310130D12,34NMSCNONREF', ['2026-01-30', '2026-01-31', -1234n]],
] as const)('MT940 keeps equal amounts in different statements on different %s', async (_name, second, expected) => {
  const first = dayReport('STARTUMS', '00001/1', '260129EUR100,00', [':61:2601300130D12,34NMSCNONREF'], '260130EUR87,66');
  const next = dayReport('STARTUMS', '00002/1', '260130EUR87,66', [second], '260131EUR75,32');
  const result = await readPortion([...first, ...next], replayWindow);
  complete(result);
  expect(result.bookings.map(({ bookingDate, valueDate, amountMinor }) => [bookingDate, valueDate, amountMinor])).toEqual([
    ['2026-01-30', '2026-01-30', -1234n],
    [...expected],
  ]);
});
