import { expect, test } from 'bun:test';
import { fakeExtraAccounts, fakeIng, fakeIngBank, fakeNow, fakeWindow, otherBankCode } from '../../src/banking/fints/fake-ing-bank';
import { createIngConnection, type IngLoginProfile } from '../../src/banking/fints/ing-connection';
import type { DiagnosticEvent } from '../../src/banking/fints/ing-reader';
import { createIngReader, ingBankCode } from '../../src/banking/fints/ing-reader';
import type { ReadResult } from '../../src/banking/fints/types';
import { editedBank, type Format, formats } from '../fixtures/ing-wire';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import { dialogsOf } from '../fixtures/sync-dialog';

const json = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item));
const giro = { accountKey: fakeIng.accountKey, iban: fakeIng.iban };
const login = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin };
const severalProfile: IngLoginProfile = { ...login, accounts: [giro, fakeExtraAccounts.listed, fakeExtraAccounts.discovered] };
const windowFor = (accountKey: string) => ({ ...fakeWindow, accountKey });
const statementOrderOf = (format: Format) => (format === 'mt940' ? 'HKKAZ' : 'HKCAZ');
const notSupported = { kind: 'failed', authRejected: false, reason: 'accountNotSupported' } as const;
const discoveryFailure = { kind: 'failed', authRejected: false, reason: 'accountNotFound' } as const;
const statementDialogFailure = { kind: 'incomplete', reason: 'accountNotFound' } as const;

function amountsOf(result: ReadResult) {
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return [];
  return [...result.bookings.map((booking) => booking.amountMinor), result.balance.amountMinor];
}

test.each(formats)('%s: reads three accounts over one login with one SEPA discovery', async (format) => {
  const bank = fakeIngBank('several-accounts', format);
  const connection = createIngConnection(severalProfile, bank.exchange, fakeNow);
  const results: ReadResult[] = [];
  for (const { accountKey } of severalProfile.accounts) results.push(await connection.readAccount(accountKey, windowFor(accountKey)));
  expect(results.map(amountsOf)).toEqual([
    [-1234n, -1234n, 8000n],
    [-500n, -500n, 4300n],
    [-750n, -750n, 4400n],
  ]);
  const session = connection.session();
  expect(session).toBeDefined();
  for (const result of results) expect(result).toMatchObject({ kind: 'complete', session });
  expect(bank.seen.filter((request) => request === 'HKSYN')).toEqual(['HKSYN']);
  expect(bank.seen.filter((request) => request === 'HKSPA')).toEqual(['HKSPA']);
  expect(dialogsOf(bank.seen)[1]).toEqual(['HKIDN', 'HKSPA', 'HKEND']);
});

test.each([
  ['only IBANs the bank lists', [giro, fakeExtraAccounts.listed], false],
  ['one listed and one missing IBAN', [giro, fakeExtraAccounts.discovered], true],
] as const)(
  'a login with %s sends a separate SEPA discovery dialog before the first read only when an IBAN is missing',
  async (_name, accounts, discovers) => {
    const bank = fakeIngBank('several-accounts');
    const connection = createIngConnection({ ...login, accounts: [...accounts] }, bank.exchange, fakeNow);
    expect((await connection.readAccount(giro.accountKey, fakeWindow)).kind).toBe('complete');
    expect(dialogsOf(bank.seen)[1]).toEqual(discovers ? ['HKIDN', 'HKSPA', 'HKEND'] : ['HKIDN', 'HKSPA', 'HKKAZ', 'HKKAZ:next', 'HKEND']);
  },
);

test.each(formats)('%s: sends SEPA discovery once, before the statement order and outside the synchronization dialog', async (format) => {
  const statementOrder = statementOrderOf(format);
  const initial = await createIngReader(fakeIng, fakeIngBank('initial', format).exchange, fakeNow)(fakeWindow);
  const bank = fakeIngBank('sepa-refresh', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKSPA', statementOrder, `${statementOrder}:next`, 'HKEND'],
    ['HKIDN', 'HKSAL', 'HKEND'],
  ]);
  expect(
    dialogsOf(bank.seen)
      .flat()
      .filter((request) => request === 'HKSPA'),
  ).toEqual(['HKSPA']);
  expect(result.kind).toBe('complete');
  expect(initial.kind).toBe('complete');
  if (result.kind !== 'complete' || initial.kind !== 'complete') return;
  expect(json(result.bookings)).toBe(json(initial.bookings));
});

test.each(formats)('%s: does not carry SEPA details to an entry whose IBAN changed', async (format) => {
  let userParameters = 0;
  const { bank, exchange, state } = editedBank(
    'sepa-refresh',
    (reply) => {
      if (!reply.includes("'HIUPA:")) return reply;
      userParameters++;
      if (userParameters < 3) return reply;
      return reply.replace(`+${fakeIng.iban}+`, '+DE30500105170000000043+');
    },
    format,
  );
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  const statementOrder = statementOrderOf(format);
  expect(userParameters).toBe(3);
  expect(state.edits).toBe(1);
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
    let userParameters = 0;
    const { bank, exchange, state } = editedBank(
      'sepa-iban-only',
      (reply) => {
        if (!reply.includes("'HIUPA:")) return reply;
        userParameters++;
        if (userParameters < 4) return reply;
        return reply.replace(`:6+0000000042::280:${ingBankCode}+`, `:6+${identity}`);
      },
      format,
    );
    const stages: DiagnosticEvent[] = [];
    const result = await createIngReader(fakeIng, exchange, fakeNow, (event) => {
      if (event.kind === 'stage') stages.push(event);
    })(fakeWindow);
    const statementOrder = statementOrderOf(format);
    expect(userParameters).toBe(4);
    expect(state.edits).toBe(1);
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

test.each(formats)('%s: sends no SEPA discovery and opens no extra dialog when the bank does not offer it', async (format) => {
  const statementOrder = statementOrderOf(format);
  const bank = fakeIngBank('initial', format);
  expect((await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).kind).toBe('complete');
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', statementOrder, `${statementOrder}:next`, 'HKEND'],
    ['HKIDN', 'HKSAL', 'HKEND'],
  ]);
});

test.each([
  ['mt940', 'first run'],
  ['camt', 'first run'],
  ['mt940', 'saved session'],
  ['camt', 'saved session'],
] as const)('%s, %s: discovers an IBAN reported only in SEPA discovery before selecting the account', async (format, run) => {
  const statementOrder = statementOrderOf(format);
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
    const { bank, exchange } = editedBank(
      scenario,
      (reply) => reply.replaceAll('INGDDEFFXXX:0000000042::280', 'INGDDEFFXXX:0000000042:7:280'),
      format,
    );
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
  const { bank, exchange } = editedBank(scenario, (reply) => reply.replaceAll(':HKSPA:N', ':HKSPA:J'), format);
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  expect<unknown>(dialogsOf(bank.seen)).toEqual(dialogs);
  expectSafeDiagnostic(result).toEqual({ kind: 'actionRequired', reason: 'approvalRequired' });
});

test.each(formats)('%s: reports a missing account without a discovery dialog when no SEPA version is shared', async (format) => {
  const { bank, exchange } = editedBank('sepa-iban-only', (reply) => reply.replaceAll(/HISPAS:(\d+):3\+/g, 'HISPAS:$1:4+'), format);
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  expect(dialogsOf(bank.seen)).toEqual([['HKSYN', 'HKEND']]);
  expectSafeDiagnostic(result).toEqual(discoveryFailure);
});

test('reports a missing account without a discovery dialog when the bank parameters lack HKSPA', async () => {
  const profile = { ...login, accounts: [fakeExtraAccounts.discovered] };
  const { bank, exchange } = editedBank('several-accounts', (reply) => reply.replaceAll(':HKSPA:N', ''));
  const key = fakeExtraAccounts.discovered.accountKey;
  expectSafeDiagnostic(await createIngConnection(profile, exchange, fakeNow).readAccount(key, windowFor(key))).toEqual(discoveryFailure);
  expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
});

test.each(formats)('%s: still reports a missing account when SEPA discovery lacks its IBAN', async (format) => {
  const bank = fakeIngBank('sepa-iban-absent', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expectSafeDiagnostic(result).toEqual(discoveryFailure);
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKSPA', 'HKEND'],
  ]);
});

test.each(formats)('%s: stops before a statement order when SEPA discovery conflicts with the selected account', async (format) => {
  const bank = fakeIngBank('sepa-conflict', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKSPA'],
  ]);
  expectSafeDiagnostic(result).toEqual(statementDialogFailure);
});

test.each(['savings', 'type-absent'] as const)('reads a %s account that lists statement and balance orders', async (scenario) => {
  for (const format of formats) {
    const bank = fakeIngBank(scenario, format);
    const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') return;
    expect(result.bookings.map((booking) => booking.amountMinor)).toEqual([-1234n, -1234n]);
    expect(result.balance.amountMinor).toBe(8000n);
    const statement = statementOrderOf(format);
    expect(bank.seen.filter((order) => /HKKAZ|HKCAZ|HKSAL/.test(order))).toEqual([statement, `${statement}:next`, 'HKSAL']);
  }
});

test.each([
  'savings-without-orders',
  'fixed-deposit',
  'foreign-currency',
  'other-bank',
  'type-other',
  'type-absent-without-statements',
  'type-absent-without-balance',
] as const)('does not place balance or statement orders for the %s account', async (scenario) => {
  for (const format of formats) {
    const bank = fakeIngBank(scenario, format);
    expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual(notSupported);
    expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
  }
});

test.each(formats)('%s: stops before the first order when the bank withdraws the balance order', async (format) => {
  const bank = fakeIngBank('type-absent-withdrawn', format);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'incomplete',
    reason: 'accountNotSupported',
  });
  expect(bank.seen).toEqual(['HKSYN', 'HKEND', 'HKIDN']);
});

test.each(formats)('%s: accepts a stated checking type and stops when the account lacks statement orders', async (format) => {
  const bank = fakeIngBank('checking-without-statements', format);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'failed',
    authRejected: false,
    reason: 'ordersUnavailable',
  });
  expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
});

test.each([
  ['missing account', '+DE57500105170000000042+', '+DE57500105170000000043+', 'accountNotFound'],
  ['absent IBAN without SEPA discovery', '+DE57500105170000000042+', '++', 'accountNotFound'],
  ['unsupported order', '+HKKAZ:1+HKSAL:1', '+HKKAZ:1', 'ordersUnavailable'],
  ['advertised shorter lookback', 'HIKAZS:7:6+1+1+0+90', 'HIKAZS:7:6+1+1+0+3', 'lookbackExceeded'],
  ['advertised lookback that counts today', 'HIKAZS:7:6+1+1+0+90', 'HIKAZS:7:6+1+1+0+31', 'lookbackExceeded'],
] as const)('validates %s from the bank before placing an order', async (_name, from, to, reason) => {
  const { bank, exchange } = editedBank('initial', (reply) => reply.replaceAll(from, to));
  expectSafeDiagnostic(await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'failed',
    authRejected: false,
    reason,
  });
  expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
});
