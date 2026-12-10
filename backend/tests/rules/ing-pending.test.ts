import { expect, test } from 'bun:test';
import type { Message, Segment } from 'lib-fints';
import type { MismatchDetail } from '../../src/banking/fints/checks';
import { ValidationError } from '../../src/banking/fints/checks';
import { readPendingEntries } from '../../src/banking/fints/ing-pending';
import { readStatementPortions, startAccountRead } from '../../src/banking/fints/ing-statement-pages';
import { ingCamtFormat, type StatementOrder } from '../../src/banking/fints/ing-statements';
import { untracked } from '../../src/banking/fints/library-calls';
import type { FailureReason } from '../../src/banking/fints/types';

type Fields = Record<string, unknown>;

const ownAccount = 'OWN-ACCOUNT';
const matchesOwn = (identity: string) => identity === ownAccount;

const mtEntry = (): Fields => ({
  amountText: '-5.00',
  valueDateText: '2026-02-02',
  bookingMonthDay: '0201',
  fundsCode: '',
  purpose: 'Fixture pending',
  bookingText: 'Kartenzahlung',
  bankReference: 'NONREF',
});

const mtStatement = (): Fields => ({
  account: ownAccount,
  transactionReference: 'Pending fixture',
  number: '0',
  transactions: [mtEntry()],
  floorLimits: [{ currency: 'EUR', mark: undefined, amountText: '0.' }],
  debitSummary: { count: 1, currency: 'EUR', amountText: '5.00' },
  creditSummary: { count: 0, currency: 'EUR', amountText: '0.' },
});

const camtEntry = (): Fields => ({
  amountText: '-5.00',
  currency: 'EUR',
  bookingDateText: '2026-02-01',
  valueDateText: '2026-02-02',
  purpose: 'Fixture pending',
  bankReference: '',
});

const camtStatement = (): Fields => ({
  account: ownAccount,
  accountCurrency: 'EUR',
  transactionReference: 'Pending/fixture',
  transactions: [camtEntry()],
});

const statementFor = (order: StatementOrder) => (order === 'HKKAZ' ? mtStatement() : camtStatement());

function withEntry(order: StatementOrder, change: (entry: Fields) => Fields): Fields {
  const statement = statementFor(order);
  const entry = order === 'HKKAZ' ? mtEntry() : camtEntry();
  return { ...statement, transactions: [change(entry)] };
}

function failureDetailOf(run: () => unknown): { reason: FailureReason; detail: MismatchDetail | undefined } | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return error instanceof ValidationError ? { reason: error.reason, detail: error.detail } : undefined;
  }
}

const failure = (run: () => unknown): FailureReason | undefined => failureDetailOf(run)?.reason;

const read = (noted: unknown, order: StatementOrder, parts = 1) => readPendingEntries(noted, order, parts, matchesOwn);
const reasonOf = (noted: unknown, order: StatementOrder, parts = 1) => failure(() => read(noted, order, parts));
const detailOf = (noted: unknown, order: StatementOrder, parts = 1) => failureDetailOf(() => read(noted, order, parts));

test('reads the MT942 fixture entry', () => {
  expect(read([mtStatement()], 'HKKAZ')).toEqual([
    {
      amountMinor: -500n,
      currency: 'EUR',
      bookingDate: '2026-02-01',
      valueDate: '2026-02-02',
      bankReference: 'NONREF',
      description: 'Fixture pending',
    },
  ]);
});

test('reads the camt fixture entry and omits an empty bank reference', () => {
  expect(read([camtStatement()], 'HKCAZ')).toEqual([
    { amountMinor: -500n, currency: 'EUR', bookingDate: '2026-02-01', valueDate: '2026-02-02', description: 'Fixture pending' },
  ]);
});

test.each(['HKKAZ', 'HKCAZ'] as const)('%s: no pending part and no statements reads nothing', (order) => {
  expect(read([], order, 0)).toEqual([]);
});

test.each(['HKKAZ', 'HKCAZ'] as const)('%s: reads every statement in order', (order) => {
  const second = withEntry(order, (entry) => ({ ...entry, amountText: '-5.00', purpose: 'Second' }));
  const entries = read([statementFor(order), second], order, 1);
  expect(entries.map((entry) => entry.description)).toEqual(['Fixture pending', 'Second']);
});

test.each([
  ['a missing list', undefined, 1, 'replyMalformed'],
  ['a record instead of a list', {}, 1, 'replyMalformed'],
  ['one part with an empty list', [], 1, 'pendingInvalid'],
  ['two parts with one statement', 'one', 2, 'pendingInvalid'],
  ['no part with one statement', 'one', 0, 'pendingInvalid'],
] as const)('%s fails with %s', (_name, noted, parts, reason) => {
  for (const order of ['HKKAZ', 'HKCAZ'] as const) {
    expect(reasonOf(noted === 'one' ? [statementFor(order)] : noted, order, parts)).toBe(reason);
  }
});

test.each([
  ['a statement that is not a record', () => 'statement', 'replyMalformed'],
  ['another account', (statement: Fields) => ({ ...statement, account: 'OTHER-ACCOUNT' }), 'statementAccountMismatch'],
  ['an empty account', (statement: Fields) => ({ ...statement, account: '' }), 'statementAccountMismatch'],
  ['a missing account', (statement: Fields) => ({ ...statement, account: undefined }), 'statementAccountMismatch'],
  ['an empty reference', (statement: Fields) => ({ ...statement, transactionReference: '' }), 'pendingInvalid'],
  ['a missing reference', (statement: Fields) => ({ ...statement, transactionReference: undefined }), 'pendingInvalid'],
  ['entries that are not a list', (statement: Fields) => ({ ...statement, transactions: {} }), 'replyMalformed'],
  ['an entry that is not a record', (statement: Fields) => ({ ...statement, transactions: ['entry'] }), 'pendingInvalid'],
  [
    'an unparsable amount',
    (statement: Fields) => ({ ...statement, transactions: [{ ...firstEntry(statement), amountText: '5,00' }] }),
    'pendingInvalid',
  ],
  [
    'a description that is not text',
    (statement: Fields) => ({ ...statement, transactions: [{ ...firstEntry(statement), purpose: 5 }] }),
    'pendingInvalid',
  ],
  [
    'a bank reference that is not text',
    (statement: Fields) => ({ ...statement, transactions: [{ ...firstEntry(statement), bankReference: 5 }] }),
    'pendingInvalid',
  ],
] as const)('both formats: %s fails with %s', (_name, change, reason) => {
  for (const order of ['HKKAZ', 'HKCAZ'] as const) expect(reasonOf([change(statementFor(order))], order)).toBe(reason);
});

function firstEntry(statement: Fields): Fields {
  const entries = statement.transactions;
  const entry = Array.isArray(entries) ? entries[0] : undefined;
  return typeof entry === 'object' && entry !== null ? { ...entry } : {};
}

test.each([
  ['missing floors', { floorLimits: undefined }, 'pendingInvalid'],
  ['an empty floor list', { floorLimits: [] }, 'pendingInvalid'],
  [
    'three floors',
    {
      floorLimits: [
        { currency: 'EUR', mark: 'D', amountText: '0.' },
        { currency: 'EUR', mark: 'C', amountText: '0.' },
        { currency: 'EUR', mark: undefined, amountText: '0.' },
      ],
    },
    'pendingInvalid',
  ],
  ['a floor that is not a record', { floorLimits: ['EUR0,'] }, 'pendingInvalid'],
  ['a non-EUR floor', { floorLimits: [{ currency: 'USD', mark: undefined, amountText: '0.' }] }, 'pendingInvalid'],
  ['a floor with an unknown mark', { floorLimits: [{ currency: 'EUR', mark: 'X', amountText: '0.' }] }, 'pendingInvalid'],
  ['an unparsable floor', { floorLimits: [{ currency: 'EUR', mark: undefined, amountText: 'x' }] }, 'pendingInvalid'],
  ['a negative floor', { floorLimits: [{ currency: 'EUR', mark: 'D', amountText: '-1.00' }] }, 'pendingInvalid'],
  ['a :90D: sum mismatch', { debitSummary: { count: 1, currency: 'EUR', amountText: '6.00' } }, 'pendingIncomplete'],
  ['a :90D: count mismatch', { debitSummary: { count: 2, currency: 'EUR', amountText: '5.00' } }, 'pendingIncomplete'],
  ['a :90C: sum mismatch', { creditSummary: { count: 0, currency: 'EUR', amountText: '0.01' } }, 'pendingIncomplete'],
  ['a :90C: count mismatch', { creditSummary: { count: 1, currency: 'EUR', amountText: '0.' } }, 'pendingIncomplete'],
  ['a non-EUR :90D:', { debitSummary: { count: 1, currency: 'USD', amountText: '5.00' } }, 'pendingInvalid'],
  ['a non-EUR :90C:', { creditSummary: { count: 0, currency: 'USD', amountText: '0.' } }, 'pendingInvalid'],
  ['an unparsable :90D: sum', { debitSummary: { count: 1, currency: 'EUR', amountText: '' } }, 'pendingInvalid'],
  ['a :90D: count that is not a number', { debitSummary: { count: '1', currency: 'EUR', amountText: '5.00' } }, 'pendingInvalid'],
  ['a :90D: that is not a record', { debitSummary: '1EUR5,00' }, 'pendingInvalid'],
] as const)('MT942: %s fails with %s', (_name, change, reason) => {
  expect(reasonOf([{ ...mtStatement(), ...change }], 'HKKAZ')).toBe(reason);
});

test.each([
  ['a zero :90D: summary with debit entries', { debitSummary: { count: 0, currency: 'EUR', amountText: '0.' } }, 'pendingDebitSummaryZero'],
  ['a :90D: count mismatch', { debitSummary: { count: 2, currency: 'EUR', amountText: '5.00' } }, 'pendingDebitCount'],
  ['a :90D: sum mismatch', { debitSummary: { count: 1, currency: 'EUR', amountText: '6.00' } }, 'pendingDebitSum'],
  [
    'a zero :90C: summary with credit entries',
    {
      transactions: [{ ...mtEntry(), amountText: '5.00' }],
      debitSummary: undefined,
      creditSummary: { count: 0, currency: 'EUR', amountText: '0.' },
    },
    'pendingCreditSummaryZero',
  ],
  ['a :90C: count mismatch', { creditSummary: { count: 1, currency: 'EUR', amountText: '0.' } }, 'pendingCreditCount'],
  ['a :90C: sum mismatch', { creditSummary: { count: 0, currency: 'EUR', amountText: '0.01' } }, 'pendingCreditSum'],
] as const)('MT942: %s reports pendingIncomplete detail %s', (_name, change, detail) => {
  expect(detailOf([{ ...mtStatement(), ...change }], 'HKKAZ')).toEqual({ reason: 'pendingIncomplete', detail });
});

test('MT942: accepts zero and non-zero EUR floors for debit and credit', () => {
  const floorLimits = [
    { currency: 'EUR', mark: 'D', amountText: '0.' },
    { currency: 'EUR', mark: 'C', amountText: '12.50' },
  ];
  expect(read([{ ...mtStatement(), floorLimits }], 'HKKAZ')).toHaveLength(1);
  const ingObserved = {
    ...mtStatement(),
    floorLimits: [{ currency: 'EUR', mark: 'D', amountText: '10.00' }],
    debitSummary: undefined,
    creditSummary: undefined,
    transactions: [mtEntry(), { ...mtEntry(), amountText: '-10.00' }],
  };
  expect(read([ingObserved], 'HKKAZ').map((entry) => entry.amountMinor)).toEqual([-500n, -1000n]);
});

test('MT942: accepts a statement without summaries', () => {
  expect(read([{ ...mtStatement(), debitSummary: undefined, creditSummary: undefined }], 'HKKAZ')).toHaveLength(1);
});

test('MT942: sums debit and credit entries separately', () => {
  const transactions = [mtEntry(), { ...mtEntry(), amountText: '-2.50' }, { ...mtEntry(), amountText: '1.25' }];
  const statement = {
    ...mtStatement(),
    transactions,
    debitSummary: { count: 2, currency: 'EUR', amountText: '7.50' },
    creditSummary: { count: 1, currency: 'EUR', amountText: '1.25' },
  };
  expect(read([statement], 'HKKAZ').map((entry) => entry.amountMinor)).toEqual([-500n, -250n, 125n]);
});

test.each([
  ['the value year', '2026-02-02', '0201', '2026-02-01'],
  ['the year before', '2026-01-02', '1231', '2025-12-31'],
  ['the year after', '2026-12-31', '0101', '2027-01-01'],
  ['a leap day of the year before', '2025-01-01', '0229', '2024-02-29'],
] as const)('MT942: picks the booking date in %s', (_name, valueDateText, bookingMonthDay, bookingDate) => {
  const [entry] = read([withEntry('HKKAZ', (fields) => ({ ...fields, valueDateText, bookingMonthDay }))], 'HKKAZ');
  expect(entry?.bookingDate).toBe(bookingDate);
  expect(entry?.valueDate).toBe(valueDateText);
});

test('MT942: an entry without booking day has no booking date', () => {
  const [entry] = read([withEntry('HKKAZ', (fields) => ({ ...fields, bookingMonthDay: undefined }))], 'HKKAZ');
  expect(entry).toEqual({
    amountMinor: -500n,
    currency: 'EUR',
    valueDate: '2026-02-02',
    bankReference: 'NONREF',
    description: 'Fixture pending',
  });
});

test('MT942: falls back to the booking text and omits empty texts', () => {
  const [entry] = read([withEntry('HKKAZ', (fields) => ({ ...fields, purpose: '', bankReference: '' }))], 'HKKAZ');
  expect(entry).toEqual({
    amountMinor: -500n,
    currency: 'EUR',
    bookingDate: '2026-02-01',
    valueDate: '2026-02-02',
    description: 'Kartenzahlung',
  });
  const [bare] = read([withEntry('HKKAZ', (fields) => ({ ...fields, purpose: '', bookingText: undefined }))], 'HKKAZ');
  expect(bare).not.toHaveProperty('description');
});

test('MT942: accepts the funds code R', () => {
  expect(read([withEntry('HKKAZ', (fields) => ({ ...fields, fundsCode: 'R' }))], 'HKKAZ')).toHaveLength(1);
});

test.each([
  ['a foreign funds code', { fundsCode: 'X' }],
  ['an impossible value date', { valueDateText: '2026-02-30' }],
  ['a missing value date', { valueDateText: undefined }],
  ['a value date with time', { valueDateText: '2026-02-02T00:00:00' }],
  ['an impossible booking day', { bookingMonthDay: '0230' }],
  ['a booking month 13', { bookingMonthDay: '1301' }],
  ['a booking day with letters', { bookingMonthDay: '02a1' }],
  ['a booking day that is not text', { bookingMonthDay: 201 }],
] as const)('MT942: %s fails with pendingInvalid', (_name, change) => {
  expect(reasonOf([withEntry('HKKAZ', (fields) => ({ ...fields, ...change }))], 'HKKAZ')).toBe('pendingInvalid');
});

test('camt: ignores floors and accepts a missing account currency', () => {
  expect(
    read([{ ...camtStatement(), accountCurrency: undefined, floorLimits: [{ currency: 'EUR', amountText: '10.00' }] }], 'HKCAZ'),
  ).toHaveLength(1);
});

test.each([
  ['only a booking date', { valueDateText: undefined }, { bookingDate: '2026-02-01' }],
  ['only a value date', { bookingDateText: undefined }, { valueDate: '2026-02-02' }],
] as const)('camt: accepts %s', (_name, change, dates) => {
  const [entry] = read([withEntry('HKCAZ', (fields) => ({ ...fields, ...change }))], 'HKCAZ');
  expect(entry).toEqual({ amountMinor: -500n, currency: 'EUR', ...dates, description: 'Fixture pending' });
});

test.each([
  ['a non-EUR account', { accountCurrency: 'USD' }],
  ['an account currency that is not text', { accountCurrency: 5 }],
] as const)('camt: %s fails with pendingInvalid', (_name, change) => {
  expect(reasonOf([{ ...camtStatement(), ...change }], 'HKCAZ')).toBe('pendingInvalid');
});

test.each([
  ['a non-EUR entry', { currency: 'USD' }],
  ['a missing entry currency', { currency: undefined }],
  ['a DtTm booking date', { bookingDateText: '2026-02-01T10:00:00' }],
  ['a DtTm value date', { valueDateText: '2026-02-02T10:00:00+01:00' }],
  ['no dates', { bookingDateText: undefined, valueDateText: undefined }],
  ['an impossible booking date', { bookingDateText: '2026-02-30' }],
  ['an empty value date', { valueDateText: '' }],
] as const)('camt: %s fails with pendingInvalid', (_name, change) => {
  expect(reasonOf([withEntry('HKCAZ', (fields) => ({ ...fields, ...change }))], 'HKCAZ')).toBe('pendingInvalid');
});

const portionAccount = { iban: 'DE00PORTIONFIXTURE', accountNumber: '0000000042', subAccountId: undefined };

function portionRead(order: StatementOrder, notedTransactions: unknown) {
  const read = startAccountRead(portionAccount, '2026-01-01', '2026-01-31');
  read.statementOrder = order;
  const header = { segId: order, segNr: 3, version: order === 'HKKAZ' ? 7 : 1 };
  const request = { header } as unknown as Segment;
  const booked =
    order === 'HKKAZ'
      ? { bookedTransactions: 'booked' }
      : { account: { iban: portionAccount.iban }, camtDescriptor: ingCamtFormat, bookedTransactions: ['booked'] };
  const portion = {
    header: { segId: order === 'HKKAZ' ? 'HIKAZ' : 'HICAZ', refSegNr: 3, version: header.version },
    ...booked,
    notedTransactions,
  };
  const response = { findAllSegments: () => [portion] } as unknown as Message;
  readStatementPortions(response, request, read, untracked);
  return read;
}

test.each([
  ['HKKAZ', 'absent', undefined, 0],
  ['HKKAZ', 'empty', '', 0],
  ['HKKAZ', 'a part', 'pending', 1],
  ['HKCAZ', 'absent', undefined, 0],
  ['HKCAZ', 'one empty part', [''], 0],
  ['HKCAZ', 'an empty and a filled part', ['', 'pending'], 1],
  ['HKCAZ', 'two parts', ['pending', 'more'], 2],
] as const)('%s: counts the parts of a pending element that is %s', (order, _name, noted, parts) => {
  expect(portionRead(order, noted).notedParts).toBe(parts);
});

test.each([
  ['HKKAZ', 'a number', 5],
  ['HKKAZ', 'a list', ['pending']],
  ['HKCAZ', 'a number', 5],
  ['HKCAZ', 'text', 'pending'],
  ['HKCAZ', 'a list with a number', ['pending', 5]],
] as const)('%s: a pending element that is %s is replyMalformed', (order, _name, noted) => {
  expect(failure(() => portionRead(order, noted))).toBe('replyMalformed');
});

test('HKCAZ: an empty and a filled part need one pending statement', () => {
  const parts = portionRead('HKCAZ', ['', 'pending']).notedParts;
  expect(reasonOf([], 'HKCAZ', parts)).toBe('pendingInvalid');
  expect(read([camtStatement()], 'HKCAZ', parts)).toHaveLength(1);
});

test('passes the statement account to the account check', () => {
  const seen: string[] = [];
  readPendingEntries([mtStatement()], 'HKKAZ', 1, (identity) => {
    seen.push(identity);
    return true;
  });
  expect(seen).toEqual([ownAccount]);
});
