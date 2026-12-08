import { describe, expect, spyOn, test } from 'bun:test';
import type { BankAccount, FinTSTransport } from 'lib-fints';
import { FinTSClient, FinTSConfig, finTsAccountTypeToEnum } from 'lib-fints';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import {
  fakeExtraAccounts,
  fakeIng,
  fakeIngBank,
  fakeNow,
  fakePending,
  fakeWindow,
  lastDayWindow,
  otherBankCode,
  privateCanary,
} from '../../src/banking/fints/fake-ing-bank';
import { createIngConnection } from '../../src/banking/fints/ing-connection';
import type { DiagnosticEvent } from '../../src/banking/fints/ing-reader';
import { createIngReader, ingBankCode, matchesSupportedAccount } from '../../src/banking/fints/ing-reader';
import { createIngTransport, ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import { syncAccount } from '../../src/banking/sync';
import { MemoryAccountStore } from '../fixtures/memory-account-store';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import { dialogsOf, orderInSynchronizationDialog } from '../fixtures/sync-dialog';

const json = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item));

test.each(['mt940', 'camt'] as const)('%s: reads all booked pages and the independently returned balance', async (format) => {
  const bank = fakeIngBank('initial', format);
  const read = createIngReader(fakeIng, bank.exchange, fakeNow);
  expect(bank.seen).toEqual([]);
  const result = await read(fakeWindow);
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return;
  expect(
    result.bookings.map(({ bookingDate, valueDate, amountMinor, currency, entryStatus }) => [
      bookingDate,
      valueDate,
      amountMinor,
      currency,
      entryStatus,
    ]),
  ).toEqual([
    ['2026-01-06', '2026-01-07', -1234n, 'EUR', 'booked'],
    ['2026-01-06', '2026-01-07', -1234n, 'EUR', 'booked'],
  ]);
  expect(result.balance).toEqual({ kind: 'booked', amountMinor: 8000n, currency: 'EUR', observedAt: '2026-02-01T12:34:56.000Z' });
  expect(bank.synchronizedIds).toEqual(['0']);
  expect(bank.seen.filter((order) => /HKKAZ|HKCAZ|HKSAL/.test(order))).toEqual(
    format === 'mt940' ? ['HKKAZ', 'HKKAZ:next', 'HKSAL'] : ['HKCAZ', 'HKCAZ:next', 'HKSAL'],
  );
  for (const privateValue of [fakeIng.pin, fakeIng.userId, fakeIng.iban, privateCanary]) {
    expect(result.session).not.toContain(privateValue);
  }
});

test.each(['mt940', 'camt'] as const)('%s: a complete read carries the last closing balance on the requested day', async (format) => {
  const result = await createIngReader(fakeIng, fakeIngBank('initial', format).exchange, fakeNow)(fakeWindow);
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return;
  expect(result.closingBalance).toEqual({ day: fakeWindow.to, amountMinor: 7532n, currency: 'EUR' });
});

test.each(['mt940', 'camt'] as const)('%s: returns exactly the fixture pending entry', async (format) => {
  const result = await createIngReader(fakeIng, fakeIngBank('initial', format).exchange, fakeNow)(fakeWindow);
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return;
  expect(result.pending).toEqual([{ ...fakePending }]);
  expect(result.bookings.every((booking) => booking.entryStatus === 'booked')).toBe(true);
});

test.each(['mt940', 'camt'] as const)('%s: an answer without a pending part has no pending entries', async (format) => {
  const result = await createIngReader(fakeIng, fakeIngBank('no-pending', format).exchange, fakeNow)(fakeWindow);
  expect(result).toMatchObject({ kind: 'complete', pending: [] });
});

test.each(['mt940', 'camt'] as const)('%s: reads the pending entry of each account over one login', async (format) => {
  const accounts = [{ accountKey: fakeIng.accountKey, iban: fakeIng.iban }, fakeExtraAccounts.listed, fakeExtraAccounts.discovered];
  const connection = createIngConnection(
    { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin, accounts },
    fakeIngBank('several-accounts', format).exchange,
    fakeNow,
  );
  for (const { accountKey } of accounts) {
    const result = await connection.readAccount(accountKey, { ...fakeWindow, accountKey });
    expect(result).toMatchObject({ kind: 'complete', pending: [{ ...fakePending }] });
  }
});

test.each([
  ['mt940', 'pending-wrong-account', 'statementAccountMismatch'],
  ['camt', 'pending-wrong-account', 'statementAccountMismatch'],
  ['mt940', 'pending-floor', 'pendingIncomplete'],
  ['mt940', 'pending-sum', 'pendingIncomplete'],
  ['camt', 'pending-sum', 'unexpectedError'],
  ['mt940', 'pending-frame', 'unexpectedError'],
  ['camt', 'pending-frame', 'unexpectedError'],
  ['mt940', 'pending-bad-date', 'unexpectedError'],
  ['camt', 'pending-bad-date', 'unexpectedError'],
] as const)('%s: a read with %s is incomplete with %s', async (format, scenario, reason) => {
  const bank = fakeIngBank(scenario, format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason });
  expect(bank.seen).not.toContain('HKSAL');
});

test.each(['mt940', 'camt'] as const)('%s: an empty pending element counts as no pending part', async (format) => {
  const bank = fakeIngBank('no-pending', format);
  const segment = format === 'mt940' ? 'HIKAZ' : 'HICAZ';
  let edited = 0;
  const exchange: FinTSTransport = async (url, wire) => {
    const reply = await bank.exchange(url, wire);
    const end = reply.lastIndexOf("'HNHBS:");
    if (!wire.includes('PAGE?+2') || !reply.includes(`'${segment}:`) || end < 0) return reply;
    edited++;
    const changed = `${reply.slice(0, end)}+@0@${reply.slice(end)}`;
    return changed.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(changed.length).padStart(12, '0')}`);
  };
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  expect(edited).toBe(1);
  expect(result).toMatchObject({ kind: 'complete', pending: [] });
});

async function readWithNoted(format: 'mt940' | 'camt', change: (noted: unknown) => unknown) {
  const original = FinTSClient.prototype.getAccountStatements;
  const spy = spyOn(FinTSClient.prototype, 'getAccountStatements').mockImplementation(async function (
    this: FinTSClient,
    ...args: Parameters<FinTSClient['getAccountStatements']>
  ) {
    const response = await original.apply(this, args);
    return { ...response, notedStatements: change(response.notedStatements) } as typeof response;
  });
  try {
    return await createIngReader(fakeIng, fakeIngBank('initial', format).exchange, fakeNow)(fakeWindow);
  } finally {
    spy.mockRestore();
  }
}

test.each([
  ['mt940', 'missing', () => undefined, 'replyMalformed'],
  ['camt', 'missing', () => undefined, 'replyMalformed'],
  ['mt940', 'fewer than the pending parts', () => [], 'pendingInvalid'],
  ['camt', 'fewer than the pending parts', () => [], 'pendingInvalid'],
  ['mt940', 'not records', (noted: unknown) => (Array.isArray(noted) ? noted.map(() => privateCanary) : noted), 'replyMalformed'],
] as const)('%s: pending statements that are %s end incomplete', async (format, _name, change, reason) => {
  expectSafeDiagnostic(await readWithNoted(format, change)).toEqual({ kind: 'incomplete', reason });
});

test('camt: a floor in the MT942 part does not touch the camt pending part', async () => {
  const result = await createIngReader(fakeIng, fakeIngBank('pending-floor', 'camt').exchange, fakeNow)(fakeWindow);
  expect(result).toMatchObject({ kind: 'complete', pending: [{ ...fakePending }] });
});

test('refreshes capabilities in a new reader without requesting another system ID', async () => {
  const first = await createIngReader(fakeIng, fakeIngBank('initial').exchange, fakeNow)(fakeWindow);
  expect(first.kind).toBe('complete');
  if (first.kind !== 'complete') return;
  const bank = fakeIngBank('repeat');
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow, first.session);
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return;
  expect(bank.seen).not.toContain('HKSYN');
  expect(bank.synchronizedIds).toEqual(['FAKE-ING-SYSTEM']);
  expect(result.bookings.map((booking) => booking.amountMinor)).toEqual([-1234n, -1234n, 1n]);
});

test('does not use a URL advertised in bank parameters for later requests', async () => {
  const bank = fakeIngBank('redirect-bpd');
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(result.kind).toBe('complete');
  expect(bank.seen).toContain('HKSAL');
});

test('rejects another profile, altered session and invalid windows before transport', async () => {
  const first = await createIngReader(fakeIng, fakeIngBank('initial').exchange, fakeNow)(fakeWindow);
  expect(first.kind).toBe('complete');
  if (first.kind !== 'complete') return;
  const bank = fakeIngBank('initial');
  const read = createIngReader(fakeIng, bank.exchange, fakeNow);
  const badSession = first.session.replace('FAKE-ING-SYSTEM', 'ALTERED-SYSTEM');
  expect(badSession).not.toBe(first.session);
  for (const [window, session, reason] of [
    [{ ...fakeWindow, accountKey: 'wrong' }, first.session, 'invalidWindow'],
    [{ ...fakeWindow, to: '2026-02-01' }, undefined, 'invalidWindow'],
    [{ ...fakeWindow, from: '2025-10-01' }, undefined, 'lookbackExceeded'],
    [{ ...fakeWindow, from: '2026-01-32' }, undefined, 'invalidWindow'],
    [{ ...fakeWindow, from: '2026-01-01\n' }, undefined, 'invalidWindow'],
    [{ ...fakeWindow, from: '2026-02-01' }, undefined, 'invalidWindow'],
    [fakeWindow, badSession, 'invalidSession'],
    [fakeWindow, privateCanary, 'invalidSession'],
    [fakeWindow, '[]', 'invalidSession'],
  ] as const) {
    expectSafeDiagnostic(await read(window, session)).toEqual({ kind: 'failed', authRejected: false, reason });
  }
  const other = createIngReader({ ...fakeIng, productId: 'OTHER-SYNTHETIC-PRODUCT' }, bank.exchange, fakeNow);
  expectSafeDiagnostic(await other(fakeWindow, first.session)).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidSession' });
  expect(bank.seen).toEqual([]);
});

test.each(['mt940', 'camt'] as const)('%s: a reconciled empty statement is not a missing statement', async (format) => {
  const result = await createIngReader(fakeIng, fakeIngBank('empty', format).exchange, fakeNow)(fakeWindow);
  expect(result).toMatchObject({ kind: 'complete', bookings: [] });
});

test.each(['mt940', 'camt'] as const)(
  '%s: a confirmed empty period completes with the closing balance on the window end',
  async (format) => {
    const bank = fakeIngBank('empty-period', format);
    const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
    expect(result).toMatchObject({
      kind: 'complete',
      bookings: [],
      pending: [fakePending],
      closingBalance: { day: fakeWindow.to, amountMinor: 10000n, currency: 'EUR' },
    });
    expect(bank.seen).toContain('HKSAL');
  },
);

const emptyPeriodRefusals = [
  ['empty-period-booking', { kind: 'incomplete', reason: 'unexpectedBankAnswer' }],
  ['empty-period-continued', { kind: 'incomplete', reason: 'unexpectedBankAnswer' }],
  ['unclear-empty', { kind: 'incomplete', reason: 'unexpectedBankAnswer' }],
  ['empty-period-balance', { kind: 'failed', authRejected: false, reason: 'unexpectedBankAnswer' }],
] as const;

test.each(
  emptyPeriodRefusals.flatMap(([scenario, expected]) =>
    (['mt940', 'camt'] as const).map((format) => [scenario, format, expected] as const),
  ),
)('%s (%s) does not complete', async (scenario, format, expected) => {
  const bank = fakeIngBank(scenario, format);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual(expected);
  expect(bank.seen.includes('HKSAL')).toBe(scenario === 'empty-period-balance');
});

test.each([
  ['missing', 'statementSequenceBroken'],
  ['repeated-mark', 'statementSequenceBroken'],
  ['uncorrelated', 'replyUncorrelated'],
  ['unclear-empty', 'unexpectedBankAnswer'],
  ['bad-amount', 'statementUnbalanced'],
  ['bad-booking-date', 'bookingInvalid'],
  ['wrong-account', 'statementAccountMismatch'],
] as const)('does not return a batch after %s', async (scenario, reason) => {
  const bank = fakeIngBank(scenario);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'incomplete', reason });
  expect(bank.seen).not.toContain('HKSAL');
});

test.each([
  ['wrong-balance', 'balanceInvalid'],
  ['stale-balance', 'balanceBeforeWindowEnd'],
  ['unclosed', 'unexpectedBankAnswer'],
] as const)('does not complete a read after %s', async (scenario, reason) => {
  const bank = fakeIngBank(scenario);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'failed',
    authRejected: false,
    reason,
  });
});

test.each([
  ['challenge', { kind: 'actionRequired', reason: 'approvalRequired' }],
  ['rejected', { kind: 'failed', authRejected: true, reason: 'loginRejected' }],
  ['init-rejected', { kind: 'failed', authRejected: true, reason: 'initializationRefused' }],
] as const)('stops without another request after %s', async (scenario, expected) => {
  const bank = fakeIngBank(scenario);
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual(expected);
  expect(bank.seen.at(-1)).toBe(scenario === 'init-rejected' ? 'HKSYN' : 'HKKAZ:next');
});

test.each(['mt940', 'camt'] as const)('%s: refuses a reconciled statement that does not cover the requested end date', async (format) => {
  const bank = fakeIngBank('early-close', format);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'incomplete',
    reason: 'statementEndNotCovered',
  });
  expect(bank.seen).not.toContain('HKSAL');
});

test('refuses a repeated report even with a valid continuation sequence', async () => {
  const bank = fakeIngBank('duplicate-report');
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(lastDayWindow)).toEqual({
    kind: 'incomplete',
    reason: 'statementSequenceBroken',
  });
  expect(bank.seen).toContain('HKKAZ:next');
  expect(bank.seen).not.toContain('HKSAL');
});

test.each(['mt940', 'camt'] as const)(
  '%s: sends SEPA discovery once, before the statement order and outside the synchronization dialog',
  async (format) => {
    const statementOrder = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
    const initial = await createIngReader(fakeIng, fakeIngBank('initial', format).exchange, fakeNow)(fakeWindow);
    const bank = fakeIngBank('sepa-refresh', format);
    const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
    expect(dialogsOf(bank.seen)).toEqual([
      ['HKSYN', 'HKEND'],
      ['HKIDN', 'HKSPA', statementOrder, `${statementOrder}:next`, 'HKEND'],
      ['HKIDN', 'HKSAL', 'HKEND'],
    ]);
    expect(result.kind).toBe('complete');
    expect(initial.kind).toBe('complete');
    if (result.kind !== 'complete' || initial.kind !== 'complete') return;
    expect(json(result.bookings)).toBe(json(initial.bookings));
  },
);

test.each(['mt940', 'camt'] as const)('%s: sends HKSPA once per read when ING repeats the UPD in every dialog', async (format) => {
  const bank = fakeIngBank('sepa-refresh', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(result.kind).toBe('complete');
  const dialogs = dialogsOf(bank.seen);
  expect(dialogs.flat().filter((request) => request === 'HKSPA')).toEqual(['HKSPA']);
  expect(dialogs.find((dialog) => dialog[0] === 'HKIDN')).toContain('HKSPA');
});

test.each(['mt940', 'camt'] as const)('%s: does not carry SEPA details to an entry whose IBAN changed', async (format) => {
  const bank = fakeIngBank('sepa-refresh', format);
  let userParameters = 0;
  let rewritten = false;
  const exchange: FinTSTransport = async (url, wire) => {
    const reply = await bank.exchange(url, wire);
    if (!reply.includes("'HIUPA:")) return reply;
    userParameters++;
    if (userParameters < 3) return reply;
    const changed = reply.replace(`+${fakeIng.iban}+`, '+DE30500105170000000043+');
    rewritten = changed !== reply;
    return changed.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(changed.length).padStart(12, '0')}`);
  };
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  const statementOrder = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
  expect(userParameters).toBe(3);
  expect(rewritten).toBe(true);
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKSPA', statementOrder, `${statementOrder}:next`, 'HKEND'],
    ['HKIDN', 'HKSPA', 'HKSAL', 'HKEND'],
  ]);
  expect(result.kind).toBe('complete');
});

test.each([
  ['mt940', 'sub-account ID', `0000000042:7:280:${ingBankCode}+`, 'library'],
  ['camt', 'sub-account ID', `0000000042:7:280:${ingBankCode}+`, 'library'],
  ['mt940', 'bank code', `0000000042::280:${otherBankCode}+`, 'reader'],
  ['camt', 'bank code', `0000000042::280:${otherBankCode}+`, 'reader'],
  ['mt940', 'bank country', `0000000042::276:${ingBankCode}+`, 'reader'],
  ['camt', 'bank country', `0000000042::276:${ingBankCode}+`, 'reader'],
] as const)(
  '%s: sends HKSPA again and stops the read when a repeated UPD changes the %s of the account',
  async (format, _field, identity, source) => {
    const bank = fakeIngBank('sepa-iban-only', format);
    let userParameters = 0;
    let rewritten = false;
    const exchange: FinTSTransport = async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      if (!reply.includes("'HIUPA:")) return reply;
      userParameters++;
      if (userParameters < 4) return reply;
      const changed = reply.replace(`:6+0000000042::280:${ingBankCode}+`, `:6+${identity}`);
      rewritten = changed !== reply;
      return changed.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(changed.length).padStart(12, '0')}`);
    };
    const stages: DiagnosticEvent[] = [];
    const result = await createIngReader(fakeIng, exchange, fakeNow, (event) => {
      if (event.kind === 'stage') stages.push(event);
    })(fakeWindow);
    const statementOrder = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
    expect(userParameters).toBe(4);
    expect(rewritten).toBe(true);
    expect(dialogsOf(bank.seen)).toEqual([
      ['HKSYN', 'HKEND'],
      ['HKIDN', 'HKSPA', 'HKEND'],
      ['HKIDN', statementOrder, `${statementOrder}:next`, 'HKEND'],
      ['HKIDN', 'HKSPA'],
    ]);
    expectSafeDiagnostic(result).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
    expect(stages).toEqual([{ kind: 'stage', phase: 'balance', source }]);
  },
);

test('sends SEPA discovery in the statement dialog when a saved session skips synchronization', async () => {
  const first = await createIngReader(fakeIng, fakeIngBank('initial').exchange, fakeNow)(fakeWindow);
  expect(first.kind).toBe('complete');
  if (first.kind !== 'complete') return;
  const bank = fakeIngBank('sepa-refresh');
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow, first.session);
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKIDN', 'HKEND'],
    ['HKIDN', 'HKSPA', 'HKKAZ', 'HKKAZ:next', 'HKEND'],
    ['HKIDN', 'HKSAL', 'HKEND'],
  ]);
  expect(bank.synchronizedIds).toEqual(['FAKE-ING-SYSTEM']);
  expect(result.kind).toBe('complete');
});

test.each(['mt940', 'camt'] as const)(
  '%s: sends no SEPA discovery and opens no extra dialog when the bank does not offer it',
  async (format) => {
    const statementOrder = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
    const bank = fakeIngBank('initial', format);
    expect((await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).kind).toBe('complete');
    expect(dialogsOf(bank.seen)).toEqual([
      ['HKSYN', 'HKEND'],
      ['HKIDN', statementOrder, `${statementOrder}:next`, 'HKEND'],
      ['HKIDN', 'HKSAL', 'HKEND'],
    ]);
  },
);

test.each([
  ['mt940', 'first run'],
  ['camt', 'first run'],
  ['mt940', 'saved session'],
  ['camt', 'saved session'],
] as const)('%s, %s: discovers an IBAN reported only in SEPA discovery before selecting the account', async (format, run) => {
  const statementOrder = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
  const initial = await createIngReader(fakeIng, fakeIngBank('initial', format).exchange, fakeNow)(fakeWindow);
  expect(initial.kind).toBe('complete');
  if (initial.kind !== 'complete') return;
  const session = run === 'saved session' ? initial.session : undefined;
  const bank = fakeIngBank('sepa-iban-only', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow, session);
  expect(dialogsOf(bank.seen)).toEqual([
    [session ? 'HKIDN' : 'HKSYN', 'HKEND'],
    ['HKIDN', 'HKSPA', 'HKEND'],
    ['HKIDN', statementOrder, `${statementOrder}:next`, 'HKEND'],
    ['HKIDN', 'HKSAL', 'HKEND'],
  ]);
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return;
  expect(json(result.bookings)).toBe(json(initial.bookings));
});

function editedBank(scenario: IngScenario, format: 'mt940' | 'camt', from: string | RegExp, to: string) {
  const bank = fakeIngBank(scenario, format);
  const exchange: FinTSTransport = async (url, wire) => {
    const reply = (await bank.exchange(url, wire)).replaceAll(from, to);
    return reply.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(reply.length).padStart(12, '0')}`);
  };
  return { bank, exchange };
}

const discoveryFailure = { kind: 'failed', authRejected: false, reason: 'accountNotFound' } as const;
const statementDialogFailure = { kind: 'incomplete', reason: 'accountNotFound' } as const;

test.each([
  [
    'mt940',
    'sepa-iban-only',
    discoveryFailure,
    [
      ['HKSYN', 'HKEND'],
      ['HKIDN', 'HKSPA', 'HKEND'],
    ],
  ],
  [
    'camt',
    'sepa-iban-only',
    discoveryFailure,
    [
      ['HKSYN', 'HKEND'],
      ['HKIDN', 'HKSPA', 'HKEND'],
    ],
  ],
  [
    'mt940',
    'sepa-refresh',
    statementDialogFailure,
    [
      ['HKSYN', 'HKEND'],
      ['HKIDN', 'HKSPA'],
    ],
  ],
  [
    'camt',
    'sepa-refresh',
    statementDialogFailure,
    [
      ['HKSYN', 'HKEND'],
      ['HKIDN', 'HKSPA'],
    ],
  ],
] as const)(
  '%s, %s: refuses a SEPA discovery row whose sub-account conflicts with the selected account',
  async (format, scenario, expected, dialogs) => {
    const { bank, exchange } = editedBank(scenario, format, 'INGDDEFFXXX:0000000042::280', 'INGDDEFFXXX:0000000042:7:280');
    const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
    expect<unknown>(dialogsOf(bank.seen)).toEqual(dialogs);
    expectSafeDiagnostic(result).toEqual(expected);
  },
);

test.each([
  ['mt940', 'sepa-iban-only', [['HKSYN', 'HKEND']]],
  ['camt', 'sepa-iban-only', [['HKSYN', 'HKEND']]],
  ['mt940', 'sepa-refresh', [['HKSYN', 'HKEND'], ['HKIDN']]],
  ['camt', 'sepa-refresh', [['HKSYN', 'HKEND'], ['HKIDN']]],
] as const)('%s, %s: never sends SEPA discovery that the bank says needs a TAN', async (format, scenario, dialogs) => {
  const { bank, exchange } = editedBank(scenario, format, ':HKSPA:N', ':HKSPA:J');
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  expect<unknown>(dialogsOf(bank.seen)).toEqual(dialogs);
  expectSafeDiagnostic(result).toEqual({ kind: 'actionRequired', reason: 'approvalRequired' });
});

test.each(['mt940', 'camt'] as const)(
  '%s: reports a missing account without a discovery dialog when no SEPA version is shared',
  async (format) => {
    const { bank, exchange } = editedBank('sepa-iban-only', format, /HISPAS:(\d+):3\+/g, 'HISPAS:$1:4+');
    const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
    expect(dialogsOf(bank.seen)).toEqual([['HKSYN', 'HKEND']]);
    expectSafeDiagnostic(result).toEqual(discoveryFailure);
  },
);

test.each(['mt940', 'camt'] as const)('%s: still reports a missing account when SEPA discovery lacks its IBAN', async (format) => {
  const bank = fakeIngBank('sepa-iban-absent', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', authRejected: false, reason: 'accountNotFound' });
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKSPA', 'HKEND'],
  ]);
});

test.each(['mt940', 'camt'] as const)(
  '%s: stops before a statement order when SEPA discovery conflicts with the selected account',
  async (format) => {
    const bank = fakeIngBank('sepa-conflict', format);
    const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
    expect(dialogsOf(bank.seen)).toEqual([
      ['HKSYN', 'HKEND'],
      ['HKIDN', 'HKSPA'],
    ]);
    expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'accountNotFound' });
  },
);

test('a synchronization-dialog abort fails the read without halting authentication', async () => {
  const store = new MemoryAccountStore(fakeWindow.accountKey);
  const { reply: abort } = await orderInSynchronizationDialog('HKSPA');
  const failures: DiagnosticEvent[] = [];
  const abortingReader = () => {
    const bank = fakeIngBank('initial');
    let calls = 0;
    return createIngReader(
      fakeIng,
      async (url, wire) => {
        const reply = await bank.exchange(url, wire);
        return ++calls === 2 ? abort : reply;
      },
      fakeNow,
      (event) => {
        if (event.kind === 'failure') failures.push(event);
      },
    );
  };
  const aborted = await abortingReader()(fakeWindow);
  expectSafeDiagnostic(aborted).toEqual({ kind: 'failed', authRejected: false, reason: 'replyUncorrelated' });
  expect(failures).toEqual([{ kind: 'failure', reason: 'replyUncorrelated', detail: 'messageNumber' }]);
  const failed = await syncAccount(store, fakeWindow, abortingReader());
  const nextBank = fakeIngBank('initial');
  const next = await syncAccount(store.reopen(), fakeWindow, createIngReader(fakeIng, nextBank.exchange, fakeNow));
  expectSafeDiagnostic(failed).toEqual({ kind: 'failed', reason: 'replyUncorrelated' });
  expect(next.kind).toBe('complete');
  expect(dialogsOf(nextBank.seen)[0]).toEqual(['HKSYN', 'HKEND']);
});

test.each(['mt940', 'camt'] as const)('%s: accepts a dialog-start reply that refers to the literal dialog ID 0', async (format) => {
  const bank = fakeIngBank('literal-message-ref', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(result.kind).toBe('complete');
  expect(bank.seen).toContain('HKSAL');
});

test.each(['uncorrelated-auth', 'wrong-message-ref'] as const)('does not trust mismatched reply correlation: %s', async (scenario) => {
  const bank = fakeIngBank(scenario);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'incomplete',
    reason: 'replyUncorrelated',
  });
  expect(bank.seen.at(-1)).toBe('HKKAZ:next');
});

test('never sends an order using a system ID received without an active synchronization request', async () => {
  const bank = fakeIngBank('unrequested-system-id');
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'incomplete',
    reason: 'replyUncorrelated',
  });
  expect(bank.seen).toEqual(['HKSYN', 'HKEND', 'HKIDN']);
});

test('rejects a synchronization result referencing a different segment before ending the dialogue', async () => {
  const bank = fakeIngBank('wrong-system-ref');
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'failed',
    authRejected: false,
    reason: 'replyUncorrelated',
  });
  expect(bank.seen).toEqual(['HKSYN']);
});

test.each(['mt940', 'camt'] as const)('%s: reads a savings account that lists statement and balance orders', async (format) => {
  const bank = fakeIngBank('savings', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return;
  expect(result.bookings.map((booking) => booking.amountMinor)).toEqual([-1234n, -1234n]);
  expect(result.balance.amountMinor).toBe(8000n);
  const statement = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
  expect(bank.seen.filter((order) => /HKKAZ|HKCAZ|HKSAL/.test(order))).toEqual([statement, `${statement}:next`, 'HKSAL']);
});

test.each(['savings-without-orders', 'fixed-deposit'] as const)(
  'does not place balance or statement orders for the %s account',
  async (scenario) => {
    for (const format of ['mt940', 'camt'] as const) {
      const bank = fakeIngBank(scenario, format);
      expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
        kind: 'failed',
        authRejected: false,
        reason: 'accountNotSupported',
      });
      expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
    }
  },
);

test.each(['foreign-currency', 'other-bank'] as const)(
  'does not place balance or statement orders for the %s account',
  async (scenario) => {
    const bank = fakeIngBank(scenario);
    expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
      kind: 'failed',
      authRejected: false,
      reason: 'accountNotSupported',
    });
    expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
  },
);

test.each(['mt940', 'camt'] as const)('%s: reads an account whose type the bank leaves out', async (format) => {
  const bank = fakeIngBank('type-absent', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return;
  expect(result.bookings.map((booking) => booking.amountMinor)).toEqual([-1234n, -1234n]);
  expect(result.balance.amountMinor).toBe(8000n);
  const statement = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
  expect(bank.seen.filter((order) => /HKKAZ|HKCAZ|HKSAL/.test(order))).toEqual([statement, `${statement}:next`, 'HKSAL']);
});

test.each(['type-other', 'type-absent-without-statements', 'type-absent-without-balance'] as const)(
  'does not place balance or statement orders for the %s account',
  async (scenario) => {
    for (const format of ['mt940', 'camt'] as const) {
      const bank = fakeIngBank(scenario, format);
      expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
        kind: 'failed',
        authRejected: false,
        reason: 'accountNotSupported',
      });
      expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
    }
  },
);

test.each(['mt940', 'camt'] as const)('%s: stops before the first order when the bank withdraws the balance order', async (format) => {
  const bank = fakeIngBank('type-absent-withdrawn', format);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'incomplete',
    reason: 'accountNotSupported',
  });
  expect(bank.seen).toEqual(['HKSYN', 'HKEND', 'HKIDN']);
});

test.each(['mt940', 'camt'] as const)(
  '%s: accepts a stated checking type and stops when the account lacks statement orders',
  async (format) => {
    const bank = fakeIngBank('checking-without-statements', format);
    expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
      kind: 'failed',
      authRejected: false,
      reason: 'ordersUnavailable',
    });
    expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
  },
);

describe('matchesSupportedAccount', () => {
  const selected = { iban: fakeIng.iban, accountNumber: '0000000042', subAccountId: undefined };
  const permissions = (...orders: string[]) => orders.map((transId) => ({ transId, numSignatures: 1 }));
  const entry = (accountTypeCode: number | undefined, ...orders: string[]): BankAccount => ({
    accountNumber: '0000000042',
    bank: { bankId: '50010517', country: 280 },
    iban: fakeIng.iban,
    customerId: fakeIng.userId,
    accountType: finTsAccountTypeToEnum(accountTypeCode ?? 0),
    accountTypeCode,
    currency: 'EUR',
    holder1: privateCanary,
    allowedTransactions: permissions(...orders),
  });
  const configWith = (...accounts: BankAccount[]) => {
    const config = FinTSConfig.forFirstTimeUse(fakeIng.productId, '1', ingFinTsUrl, '50010517');
    config.bankingInformation.upd = { version: 1, usage: 0, bankAccounts: accounts };
    return config;
  };
  const listed = (account: BankAccount) => matchesSupportedAccount(account, selected, configWith(account));

  test.each([1, 9])('accepts the checking account type %d', (code) => {
    expect(listed(entry(code, 'HKSAL', 'HKKAZ'))).toBe(true);
    expect(listed(entry(code))).toBe(true);
  });

  test.each([0, 20, 29, 30, 50, 90, 99, 1.5, 10.5, Number.NaN])('rejects the account type %d', (code) => {
    expect(listed(entry(code, 'HKSAL', 'HKKAZ', 'HKCAZ'))).toBe(false);
  });

  test.each([
    { code: 10, orders: ['HKKAZ'] },
    { code: 10, orders: ['HKCAZ'] },
    { code: 19, orders: ['HKKAZ', 'HKCAZ'] },
  ])('accepts the savings account type $code when the account lists HKSAL and $orders', ({ code, orders }) => {
    expect(listed(entry(code, 'HKSAL', ...orders))).toBe(true);
  });

  test.each([
    { code: 10, orders: [] },
    { code: 10, orders: ['HKSAL'] },
    { code: 19, orders: ['HKKAZ', 'HKCAZ'] },
    { code: 19, orders: ['HKSAL', 'HKSPA'] },
  ])('rejects the savings account type $code when the account lists only $orders', ({ code, orders }) => {
    expect(listed(entry(code, ...orders))).toBe(false);
  });

  test.each([{ orders: ['HKKAZ'] }, { orders: ['HKCAZ'] }, { orders: ['HKKAZ', 'HKCAZ'] }])(
    'accepts a missing type when the account lists HKSAL and %o',
    ({ orders }) => {
      expect(listed(entry(undefined, 'HKSAL', ...orders))).toBe(true);
    },
  );

  test.each([{ orders: [] }, { orders: ['HKSAL'] }, { orders: ['HKKAZ', 'HKCAZ'] }, { orders: ['HKSAL', 'HKSPA'] }])(
    'rejects a missing type when the account lists only %o',
    ({ orders }) => {
      expect(listed(entry(undefined, ...orders))).toBe(false);
    },
  );

  test.each([{ code: '1' }, { code: null }, { code: true }, { code: [1] }, { code: { code: 1 } }])(
    'rejects an account type code of the wrong kind: %o',
    ({ code }) => {
      const candidate = entry(1, 'HKSAL', 'HKKAZ');
      Reflect.set(candidate, 'accountTypeCode', code);
      expect(listed(candidate)).toBe(false);
    },
  );

  const unpatched = (account: BankAccount) => {
    Reflect.deleteProperty(account, 'accountTypeCode');
    expect(Object.hasOwn(account, 'accountTypeCode')).toBe(false);
    return account;
  };

  test.each([
    { name: 'savings', code: 10 },
    { name: 'other', code: 90 },
    { name: 'unstated', code: undefined },
  ])('rejects an account without the type code property by its $name type label', ({ code }) => {
    expect(listed(unpatched(entry(code, 'HKSAL', 'HKKAZ', 'HKCAZ')))).toBe(false);
  });

  test('accepts a checking account without the type code property by its type label', () => {
    expect(listed(unpatched(entry(1, 'HKSAL', 'HKKAZ')))).toBe(true);
  });

  test('applies the permission rule only to an own type code property that is undefined', () => {
    const stated = entry(undefined, 'HKSAL', 'HKKAZ');
    expect(Object.hasOwn(stated, 'accountTypeCode')).toBe(true);
    expect(listed(stated)).toBe(true);
    expect(listed(unpatched(entry(undefined, 'HKSAL', 'HKKAZ')))).toBe(false);
  });

  test('keeps the IBAN, currency and identity checks for a missing type', () => {
    const permitted = entry(undefined, 'HKSAL', 'HKKAZ');
    expect(listed({ ...permitted, iban: 'DE43500105170000000041' })).toBe(false);
    expect(listed({ ...permitted, currency: 'USD' })).toBe(false);
    expect(listed({ ...permitted, bank: { bankId: '12345678', country: 280 } })).toBe(false);
    expect(listed({ ...permitted, accountNumber: '0000000041' })).toBe(false);
  });
});

test('reasons never carry private data', async () => {
  const scenarios = {
    initial: 'mt940',
    repeat: 'mt940',
    empty: 'mt940',
    'empty-period': 'mt940',
    'empty-period-booking': 'mt940',
    'empty-period-continued': 'mt940',
    'empty-period-balance': 'mt940',
    challenge: 'mt940',
    interrupted: 'mt940',
    malformed: 'mt940',
    rejected: 'mt940',
    'init-rejected': 'mt940',
    'login-refusal-undecodable': 'mt940',
    'init-garbage': 'mt940',
    'statement-undecodable': 'mt940',
    'login-rejected-with-zero-system-id': 'mt940',
    'init-rejected-with-zero-system-id': 'mt940',
    'uncorrelated-message-refusal': 'mt940',
    missing: 'mt940',
    'repeated-mark': 'mt940',
    uncorrelated: 'mt940',
    unclosed: 'mt940',
    'unclear-empty': 'mt940',
    'bad-amount': 'mt940',
    'bad-booking-date': 'mt940',
    'wrong-account': 'mt940',
    'wrong-balance': 'mt940',
    'stale-balance': 'mt940',
    'redirect-bpd': 'mt940',
    'early-close': 'mt940',
    'duplicate-report': 'mt940',
    'uncorrelated-auth': 'mt940',
    'wrong-message-ref': 'mt940',
    'literal-message-ref': 'mt940',
    'unrequested-system-id': 'mt940',
    'wrong-system-ref': 'mt940',
    'sepa-refresh': 'mt940',
    'sepa-conflict': 'mt940',
    'sepa-iban-only': 'mt940',
    'sepa-iban-absent': 'mt940',
    savings: 'mt940',
    'savings-without-orders': 'mt940',
    'fixed-deposit': 'mt940',
    'foreign-currency': 'mt940',
    'other-bank': 'mt940',
    'type-absent': 'mt940',
    'type-other': 'mt940',
    'type-absent-without-statements': 'mt940',
    'type-absent-without-balance': 'mt940',
    'type-absent-withdrawn': 'mt940',
    'checking-without-statements': 'mt940',
    'several-accounts': 'mt940',
    'no-pending': 'mt940',
    'pending-wrong-account': 'mt940',
    'pending-floor': 'mt940',
    'pending-sum': 'mt940',
    'pending-frame': 'mt940',
    'pending-bad-date': 'mt940',
  } satisfies Record<IngScenario, 'mt940' | 'camt'>;
  const isScenario = (name: string): name is IngScenario => Object.hasOwn(scenarios, name);
  for (const scenario of Object.keys(scenarios).filter(isScenario)) {
    for (const format of scenario === 'duplicate-report' ? [scenarios[scenario]] : (['mt940', 'camt'] as const)) {
      const window = scenario === 'duplicate-report' ? lastDayWindow : fakeWindow;
      const result = await createIngReader(fakeIng, fakeIngBank(scenario, format).exchange, fakeNow)(window);
      const completes =
        [
          'initial',
          'repeat',
          'empty',
          'empty-period',
          'redirect-bpd',
          'sepa-refresh',
          'sepa-iban-only',
          'literal-message-ref',
          'type-absent',
          'savings',
          'several-accounts',
          'no-pending',
        ].includes(scenario) ||
        (scenario === 'pending-floor' && format === 'camt') ||
        (scenario === 'bad-booking-date' && format === 'camt');
      expect(result.kind === 'complete').toBe(completes);
      if (result.kind !== 'complete') expectSafeDiagnostic(result);
    }
  }
  const secret = `${privateCanary} ${fakeIng.pin} ${fakeIng.userId} ${fakeIng.iban} 12,34`;
  const transport = createIngTransport(async () => {
    throw new Error(secret);
  });
  const refused = await createIngReader(fakeIng, transport, fakeNow)(fakeWindow);
  expectSafeDiagnostic(refused).toEqual({ kind: 'failed', authRejected: false, reason: 'transportFailed' });
  const invalidProfile = await createIngReader({ ...fakeIng, iban: secret }, transport, fakeNow)(fakeWindow);
  expectSafeDiagnostic(invalidProfile).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidProfile' });
  const unknownError = await createIngReader(fakeIng, transport, () => {
    throw new Error(secret);
  })(fakeWindow);
  expectSafeDiagnostic(unknownError).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
  const badWindow = {
    ...fakeWindow,
    get to(): string {
      throw new Error(secret);
    },
  };
  const invalidWindow = await createIngReader(fakeIng, transport, fakeNow)(badWindow).catch(() => undefined);
  expect(invalidWindow).toBeDefined();
  if (invalidWindow) expectSafeDiagnostic(invalidWindow).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidWindow' });
});

test.each([
  ['missing account', '+DE57500105170000000042+', '+DE57500105170000000043+', 'accountNotFound'],
  ['absent IBAN without SEPA discovery', '+DE57500105170000000042+', '++', 'accountNotFound'],
  ['unsupported order', '+HKKAZ:1+HKSAL:1', '+HKKAZ:1', 'ordersUnavailable'],
  ['advertised shorter lookback', 'HIKAZS:7:6+1+1+0+90', 'HIKAZS:7:6+1+1+0+3', 'lookbackExceeded'],
] as const)('validates %s from the bank before placing an order', async (_name, from, to, reason) => {
  const bank = fakeIngBank('initial');
  const read = createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      const updated = reply.replaceAll(from, to);
      return updated.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(updated.length).padStart(12, '0')}`);
    },
    fakeNow,
  );
  expectSafeDiagnostic(await read(fakeWindow)).toEqual({ kind: 'failed', authRejected: false, reason });
  expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
});

test('halts authentication on wire garbage during synchronization', async () => {
  const read = createIngReader(fakeIng, async () => privateCanary, fakeNow);
  expectSafeDiagnostic(await read(fakeWindow)).toEqual({ kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' });
});

test('halts authentication when a decodable login reply fails the envelope checks', async () => {
  const bank = fakeIngBank('initial');
  const read = createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      return reply.replace('+300+', '+299+');
    },
    fakeNow,
  );
  expectSafeDiagnostic(await read(fakeWindow)).toEqual({ kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' });
  expect(bank.seen).toEqual(['HKSYN']);
});

test('a correlated HITAN stops the reader even without an approval answer code', async () => {
  const bank = fakeIngBank('challenge');
  const read = createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      const changed = reply.replace(/HIRMS:3:2:(\d+)\+3955::[^']+/, `HITAN:3:6:$1+4++APPROVAL+${privateCanary}`);
      return changed.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(changed.length).padStart(12, '0')}`);
    },
    fakeNow,
  );
  expectSafeDiagnostic(await read(fakeWindow)).toEqual({ kind: 'actionRequired', reason: 'approvalRequired' });
  expect(bank.seen.at(-1)).toBe('HKKAZ:next');
});

test.each([
  ['9010', 'initializationRefused'],
  ['9942', 'loginRejected'],
] as const)('persists auth halt for correlated %s alongside malformed feedback', async (code, reason) => {
  const store = new MemoryAccountStore(fakeWindow.accountKey);
  const bank = fakeIngBank('init-rejected');
  const read = createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      const changed = reply.replace('9800::Stopped+9010::', `BADX::Stopped+${code}::`);
      return changed.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(changed.length).padStart(12, '0')}`);
    },
    fakeNow,
  );
  const refused = await syncAccount(store, fakeWindow, read);
  const nextBank = fakeIngBank('initial');
  const next = await syncAccount(store.reopen(), fakeWindow, createIngReader(fakeIng, nextBank.exchange, fakeNow));
  expectSafeDiagnostic(refused);
  expect({ refused, nextKind: next.kind, nextExchanges: nextBank.seen.length }).toEqual({
    refused: { kind: 'authHalted', reason },
    nextKind: 'authHalted',
    nextExchanges: 0,
  });
  expectSafeDiagnostic(next).toEqual({ kind: 'authHalted' });
  expect(bank.seen).toEqual(['HKSYN']);
});

test('malformed feedback without a correlated refusal still fails closed', async () => {
  const bank = fakeIngBank('init-rejected');
  const read = createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      return reply.replace('9800::Stopped+9010::', 'BADX::Stopped+BADY::');
    },
    fakeNow,
  );
  expectSafeDiagnostic(await read(fakeWindow)).toEqual({ kind: 'failed', authRejected: false, reason: 'replyMalformed' });
  expect(bank.seen).toEqual(['HKSYN']);
});

test('a throwing profile getter is rejected without constructing an active reader', async () => {
  const profile = {
    ...fakeIng,
    get pin(): string {
      throw new Error(privateCanary);
    },
  };
  const bank = fakeIngBank('initial');
  const read = await Promise.resolve()
    .then(() => createIngReader(profile, bank.exchange, fakeNow))
    .catch(() => undefined);
  expect(read).toBeDefined();
  if (read) expectSafeDiagnostic(await read(fakeWindow)).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidProfile' });
  expect(bank.seen).toEqual([]);
});

test('refuses a purchase replayed in the next daily statement of a continuation page', async () => {
  const bank = fakeIngBank('repeat');
  let edited = false;
  const replayed = (wire: string) => {
    const prefix = /'HIKAZ:[^+]+\+@(\d+)@/.exec(wire);
    if (!prefix) return wire;
    const start = prefix.index + prefix[0].length;
    const end = start + Number(prefix[1]);
    const payload = wire.slice(start, end);
    const changed = payload
      .replace(':61:2601300129C0,01NMSCNONREF', ':61:2601070106D12,34NMSCNONREF')
      .replace(':62F:C260131EUR75,33', ':62F:C260131EUR62,98');
    if (changed === payload) throw new Error('Fixture replay edit did not change data');
    edited = true;
    const head = wire.slice(0, start - `@${prefix[1]}@`.length);
    const reply = `${head}@${changed.length}@${changed}${wire.slice(end)}`;
    return reply.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(reply.length).padStart(12, '0')}`);
  };
  const result = await createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      return wire.includes('PAGE?+2') ? replayed(reply) : reply;
    },
    fakeNow,
  )(fakeWindow);
  expect(edited).toBe(true);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'statementSequenceBroken' });
  expect(bank.seen).not.toContain('HKSAL');
});
