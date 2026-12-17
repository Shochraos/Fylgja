import { expect, test } from 'bun:test';
import type { Segment } from 'lib-fints';
import { Message } from 'lib-fints';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../../src/banking/fints/ing-reader';
import type { FailureReason, ReadResult, ReadWindow } from '../../src/banking/fints/types';
import { editFirstBinary, editFirstBinaryInto, changed as replace, withLength as updateLength } from '../fixtures/ing-wire';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';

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

const shop = { ...purchase, description: 'Fixture shop', counterparty: 'Fixture merchant' };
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
    expect(repeat.closingBalance).toEqual({ day: fakeWindow.to, amountMinor: 7533n, currency: 'EUR' });
  });

  test(`${format}: accepts an empty or historical statement with a newer booked balance`, async () => {
    const empty = await createIngReader(fakeIng, fakeIngBank('empty', format).exchange, fakeNow)(fakeWindow);
    complete(empty);
    expect(empty.bookings).toEqual([]);
    expect(empty.balance).toEqual(bookedBalance);
    expect(empty.closingBalance).toEqual({ day: fakeWindow.to, amountMinor: 10000n, currency: 'EUR' });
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

  test(`${format}: keeps no counterparty when the statement's name is blank`, async () => {
    const [search, blank] = format === 'mt940' ? ['?32Fixture merchant', '?32   '] : ['<Nm>Fixture merchant</Nm>', '<Nm> </Nm>'];
    const result = await editStatement(format, 'initial', (payload) => replace(payload, search, blank));
    complete(result);
    const unnamed = { ...purchase, description: 'Fixture shop' };
    expect(result.bookings).toEqual([unnamed, unnamed]);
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
  ['garbled booking tag', 'statementUnreadable', ':61:', ':67:'],
  ['altered booking sign', 'statementUnbalanced', '0106D12,34', '0106C12,34'],
  ['wrong statement account', 'statementAccountMismatch', ':25:50010517/0000000042', ':25:50010517/0000000041'],
  ['wrong funds code', 'bookingInvalid', '0106D12,34', '0106DZ12,34'],
  ['missing booked opening', 'statementUnreadable', /:60F:[^\r\n]+\r\n/, ''],
  ['missing booked closing', 'statementUnreadable', /:62M:[^\r\n]+\r\n/, ''],
  ['unrecognized net-zero booking', 'statementUnreadable', ':62M:', ':67:2601070106D0,00NMSCNONREF\r\n:62M:'],
] as const)('MT940 rejects %s', async (_name, reason, search, replacement) => {
  const result = await editStatement('mt940', 'initial', (payload, continued) =>
    continued ? payload : replace(payload, search, replacement),
  );
  expectSafeDiagnostic(result).toEqual(incomplete(reason));
});

test.each([
  ['booking to booked balance mismatch', 'statementUnbalanced', '>12.34</Amt>', '>12.35</Amt>'],
  ['wrong report account', 'statementAccountMismatch', `<IBAN>${fakeIng.iban}</IBAN>`, '<IBAN>DE43500105170000000041</IBAN>'],
  ['available closing instead of booked', 'statementUnreadable', '<Cd>CLBD</Cd>', '<Cd>CLAV</Cd>'],
  ['duplicate booked type', 'statementUnreadable', '<Cd>CLBD</Cd>', '<Cd>OPBD</Cd>'],
  ['missing booked opening', 'statementUnreadable', /<Bal>.*?<\/Bal>/, ''],
  ['missing booked date', 'statementUnreadable', '<Dt><Dt>2025-12-31</Dt></Dt>', ''],
  ['invalid booked date', 'statementUnbalanced', '<Dt>2025-12-31</Dt>', '<Dt>2025-12-32</Dt>'],
  ['invalid booked sign', 'statementUnreadable', '<CdtDbtInd>CRDT</CdtDbtInd>', '<CdtDbtInd>unknown</CdtDbtInd>'],
  ['invalid booked currency', 'statementUnreadable', 'Ccy="EUR">100.00', 'Ccy="USD">100.00'],
  ['report entry count mismatch despite matching sums', 'statementUnreadable', '<NbOfNtries>1</NbOfNtries>', '<NbOfNtries>2</NbOfNtries>'],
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
  ['MT940 malformed value date', 'statementUnreadable', 'mt940', ':61:2601070106D', ':61:2602310106D'],
  ['MT940 unsupported currency', 'statementUnbalanced', 'mt940', 'EUR100,00', 'CAD100,00'],
  ['CAMT pending entry', 'statementUnreadable', 'camt', '<Cd>BOOK</Cd>', '<Cd>PDNG</Cd>'],
  ['CAMT missing value date', 'statementUnreadable', 'camt', '<ValDt><Dt>2026-01-07</Dt></ValDt>', ''],
  ['CAMT missing currency', 'statementUnreadable', 'camt', '<Amt Ccy="EUR">12.34', '<Amt>12.34'],
  ['CAMT fraction beyond EUR scale', 'bookingInvalid', 'camt', '>12.34</Amt>', '>12.345</Amt>'],
] as const)('rejects rather than normalizes invalid data: %s', async (_name, reason, format, search, replacement) => {
  const result = await editStatement(format, 'initial', (payload, continued) =>
    continued ? payload : replace(payload, search, replacement),
  );
  expectSafeDiagnostic(result).toEqual(incomplete(reason));
});

test('MT940 refuses a closing balance on the window end in another currency', async () => {
  const result = await editStatement('mt940', 'initial', (payload, continued) =>
    continued ? replace(payload, ':62F:C260131EUR', ':62F:C260131CAD') : payload,
  );
  expectSafeDiagnostic(result).toEqual(incomplete('statementUnbalanced'));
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
