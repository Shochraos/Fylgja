import { expect, test } from 'bun:test';
import type { BankStore } from '../../src/banking/account-store';
import { fakeExtraAccounts, fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../../src/banking/fints/fake-ing-bank';
import { createIngConnection } from '../../src/banking/fints/ing-connection';
import type { DiagnosticEvent } from '../../src/banking/fints/ing-diagnostic-events';
import { type FailureReason, failureReasons, type ReadResult, type ReadWindow } from '../../src/banking/fints/types';
import { accountScopedReasons, continuesAfter, type LoginReader, type LoginSyncResult, syncLogin } from '../../src/banking/login-sync';
import type { SyncResult } from '../../src/banking/sync';
import { changed, editFirstBinary } from '../fixtures/ing-wire';
import { MemoryAccountStore } from '../fixtures/memory-account-store';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';

const loginKey = '50010517';
const range = { from: '2026-01-01', to: '2026-01-31' } as const;
const giro = { accountKey: 'login-sync-giro', bankCode: loginKey, iban: 'DE02500105170000000000', currency: 'EUR' };
const extra = { ...giro, accountKey: 'login-sync-extra', iban: 'DE89370400440532013000' };
const savings = { ...giro, accountKey: 'login-sync-savings', iban: 'DE02500105170000000001' };
const stale = { ...giro, accountKey: 'login-sync-stale', iban: 'DE02500105170000000002' };
const keys = [giro.accountKey, extra.accountKey, savings.accountKey];
const reads = keys.map((accountKey) => ({ accountKey, ...range }));
const session = 'fixture-session';

const expectedScoped: readonly FailureReason[] = [
  'windowSkipsCheckpoint',
  'accountNotFound',
  'accountNotSupported',
  'ordersUnavailable',
  'lookbackExceeded',
  'statementAccountMismatch',
  'statementSequenceBroken',
  'statementUnbalanced',
  'statementEndNotCovered',
  'bookingInvalid',
  'bookingOutsideWindow',
  'balanceInvalid',
  'balanceBeforeWindowEnd',
  'pendingInvalid',
  'pendingIncomplete',
  'statementUnreadable',
  'readResultInvalid',
  'committedBookingMissing',
  'referenceReused',
  'deliveryFailed',
];

const complete: ReadResult = {
  kind: 'complete',
  session,
  pending: [],
  bookings: [
    {
      bookingDate: '2026-01-11',
      valueDate: '2026-01-12',
      entryStatus: 'booked',
      amountMinor: -155n,
      currency: 'EUR',
      description: 'unique fixture transaction text',
    },
  ],
  balance: { kind: 'booked', amountMinor: 1200n, currency: 'EUR', observedAt: '2026-01-31T00:00:00.000Z' },
  closingBalance: { day: range.to, amountMinor: 1200n, currency: 'EUR' },
};

interface ReadCall {
  readonly accountKey: string;
  readonly window: ReadWindow;
  readonly previousSession: string | undefined;
}

interface ScriptedReader extends LoginReader {
  readonly calls: ReadCall[];
}

function scriptedReader(answers: Readonly<Record<string, ReadResult>>, held: string | null = session): ScriptedReader {
  const calls: ReadCall[] = [];
  return {
    calls,
    readAccount: async (accountKey, window, previousSession) => {
      calls.push({ accountKey, window, previousSession });
      return answers[accountKey] ?? complete;
    },
    session: () => held ?? undefined,
  };
}

function recorded(store: BankStore, beforeSave: () => void = () => {}): { readonly store: BankStore; readonly calls: string[] } {
  const calls: string[] = [];
  const wrapped: BankStore = {
    withAccount: (accountKey, window, op) => {
      calls.push(`withAccount ${accountKey}`);
      return store.withAccount(accountKey, window, op);
    },
    withLogin: (key, op) =>
      store.withLogin(key, (tx) =>
        op({
          state: tx.state,
          interrupted: tx.interrupted,
          openJournal: () => tx.openJournal(),
          commit: (next) => {
            calls.push('commit');
            return tx.commit(next);
          },
          saveSession: (saved) => {
            calls.push('saveSession');
            beforeSave();
            return tx.saveSession(saved);
          },
        }),
      ),
    resetAuth: (key, options) => store.resetAuth(key, options),
    recoverInterruptedRun: (key, acknowledgement) => store.recoverInterruptedRun(key, acknowledgement),
  };
  return { store: wrapped, calls };
}

function threeAccounts(): MemoryAccountStore {
  return new MemoryAccountStore([giro, extra, savings]);
}

function synced(result: LoginSyncResult) {
  if (result.kind !== 'synced') throw new Error('expected a synced login');
  return result.accounts.map(({ accountKey, result: outcome }) => [accountKey, outcome.kind, 'reason' in outcome ? outcome.reason : null]);
}

test('reads every account under one login, commits three checkpoints and saves the session last', async () => {
  const store = threeAccounts();
  const recorder = recorded(store);
  const reader = scriptedReader({});
  const result = await syncLogin(recorder.store, loginKey, reads, reader);
  expect(synced(result)).toEqual(keys.map((key) => [key, 'complete', null]));
  expect(recorder.calls).toEqual([...keys.map((key) => `withAccount ${key}`), 'saveSession']);
  expect(reader.calls).toEqual([
    { accountKey: giro.accountKey, window: { accountKey: giro.accountKey, ...range }, previousSession: undefined },
    { accountKey: extra.accountKey, window: { accountKey: extra.accountKey, ...range }, previousSession: session },
    { accountKey: savings.accountKey, window: { accountKey: savings.accountKey, ...range }, previousSession: session },
  ]);
  for (const key of keys) expect(store.state(key).committed?.through).toBe(range.to);
  expect(store.login).toMatchObject({ authHalted: false, session, held: false });
  expect([...store.bank.logins.keys()]).toEqual([loginKey]);
});

test('each account is read with its own window', async () => {
  const store = threeAccounts();
  const reader = scriptedReader({});
  const ownWindows = [
    { accountKey: giro.accountKey, from: '2026-01-01', to: '2026-01-31' },
    { accountKey: extra.accountKey, from: '2026-01-10', to: '2026-01-31' },
  ];
  const result = await syncLogin(store, loginKey, ownWindows, reader);
  expect(synced(result)).toEqual(ownWindows.map(({ accountKey }) => [accountKey, 'complete', null]));
  expect(reader.calls.map(({ accountKey, window }) => ({ accountKey, window }))).toEqual(
    ownWindows.map((read) => ({ accountKey: read.accountKey, window: read })),
  );
});

test.each([
  [
    'throws',
    (_store: MemoryAccountStore) => {
      throw new Error('private session write text');
    },
  ],
  ['is rejected by the store', (store: MemoryAccountStore) => store.failNextCommit('rejected')],
] as const)('a session save that %s keeps every account result and saves no session', async (_case, failSave) => {
  const store = threeAccounts();
  const recorder = recorded(store, () => failSave(store));
  const result = await syncLogin(recorder.store, loginKey, reads, scriptedReader({}, 'fresh-session'));
  expect(synced(result)).toEqual(keys.map((key) => [key, 'complete', null]));
  expect(recorder.calls).toEqual([...keys.map((key) => `withAccount ${key}`), 'saveSession']);
  for (const key of keys) expect(store.state(key).committed?.through).toBe(range.to);
  expect(store.login).toMatchObject({ authHalted: false, session, held: false });
});

test('a session save lost by the store makes withLogin fail while the checkpoints stay committed', async () => {
  const store = threeAccounts();
  const recorder = recorded(store, () => store.failNextCommit('lost'));
  const result = await syncLogin(recorder.store, loginKey, reads, scriptedReader({}, 'fresh-session'));
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  for (const key of keys) expect(store.state(key).committed?.through).toBe(range.to);
  expect(store.login).toMatchObject({ authHalted: false, session, held: false });
});

test('an account-scoped failure on the second account still reads the third and keeps the second checkpoint', async () => {
  const store = threeAccounts();
  const reader = scriptedReader({ [extra.accountKey]: { kind: 'incomplete', reason: 'statementEndNotCovered' } });
  const result = await syncLogin(store, loginKey, reads, reader);
  expect(synced(result)).toEqual([
    [giro.accountKey, 'complete', null],
    [extra.accountKey, 'incomplete', 'statementEndNotCovered'],
    [savings.accountKey, 'complete', null],
  ]);
  expect(reader.calls.map((call) => call.accountKey)).toEqual(keys);
  expect(store.state(extra.accountKey).committed).toBeNull();
  expect(store.state(savings.accountKey).committed?.through).toBe(range.to);
});

test('a login refusal on the second account stores the halt, skips the third and saves no session', async () => {
  const store = threeAccounts();
  const recorder = recorded(store);
  const reader = scriptedReader({ [extra.accountKey]: { kind: 'failed', authRejected: true, reason: 'loginRejected' } }, 'fresh-session');
  const result = await syncLogin(recorder.store, loginKey, reads, reader);
  expect(recorder.calls).toEqual([`withAccount ${giro.accountKey}`, `withAccount ${extra.accountKey}`]);
  expect(synced(result)).toEqual([
    [giro.accountKey, 'complete', null],
    [extra.accountKey, 'authHalted', 'loginRejected'],
    [savings.accountKey, 'notRead', null],
  ]);
  expect(reader.calls.map((call) => call.accountKey)).toEqual([giro.accountKey, extra.accountKey]);
  expect(store.login).toMatchObject({ authHalted: true, session });
  expect(store.account(savings.accountKey).runs).toEqual([]);
});

test('actionRequired on the first account stops the run and leaves the others unread', async () => {
  const store = threeAccounts();
  const recorder = recorded(store);
  const reader = scriptedReader({ [giro.accountKey]: { kind: 'actionRequired', reason: 'approvalRequired' } }, null);
  const result = await syncLogin(recorder.store, loginKey, reads, reader);
  expect(recorder.calls).toEqual([`withAccount ${giro.accountKey}`]);
  expect(synced(result)).toEqual([
    [giro.accountKey, 'actionRequired', 'approvalRequired'],
    [extra.accountKey, 'notRead', null],
    [savings.accountKey, 'notRead', null],
  ]);
  expect(reader.calls.map((call) => call.accountKey)).toEqual([giro.accountKey]);
  expect(store.login).toMatchObject({ authHalted: false, session: null });
});

test.each([
  ['login', 'invalidSession'],
  ['transport', 'transportFailed'],
  ['dialogue', 'replyUncorrelated'],
] as const)('a %s failure (%s) stops the run', async (_source, reason) => {
  const store = threeAccounts();
  const reader = scriptedReader({ [giro.accountKey]: { kind: 'failed', authRejected: false, reason } });
  const result = await syncLogin(store, loginKey, reads, reader);
  expect(synced(result)).toEqual([
    [giro.accountKey, 'failed', reason],
    [extra.accountKey, 'notRead', null],
    [savings.accountKey, 'notRead', null],
  ]);
  expect(reader.calls.map((call) => call.accountKey)).toEqual([giro.accountKey]);
  expect(store.login.session).toBe(session);
});

test('a lost login transaction before the second account stops the run and keeps the first checkpoint', async () => {
  const store = threeAccounts();
  const reader = scriptedReader({});
  const result = await syncLogin(store, loginKey, reads, {
    readAccount: (accountKey, window, previousSession) => {
      if (accountKey === giro.accountKey) store.failNextLoginProbe();
      return reader.readAccount(accountKey, window, previousSession);
    },
    session: () => reader.session(),
  });
  expect(synced(result)).toEqual([
    [giro.accountKey, 'complete', null],
    [extra.accountKey, 'failed', 'stateWriteFailed'],
    [savings.accountKey, 'notRead', null],
  ]);
  expect(reader.calls.map((call) => call.accountKey)).toEqual([giro.accountKey]);
  expect(store.state(giro.accountKey).committed?.through).toBe(range.to);
  expect(store.account(extra.accountKey).runs).toEqual([]);
});

test('an unfinished run on a stored account outside the configuration requires recovery before any read', async () => {
  const all = new MemoryAccountStore([giro, extra, savings, stale]);
  const crashed = await all.withAccount(stale.accountKey, range, async () => {
    throw new Error('Synthetic crash after the reader started');
  });
  expectSafeDiagnostic(crashed as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  const store = new MemoryAccountStore([giro, extra, savings], all.bank);
  let sessionAsked = false;
  const reader = scriptedReader({});
  const result = await syncLogin(store, loginKey, reads, {
    readAccount: (accountKey, window, previousSession) => reader.readAccount(accountKey, window, previousSession),
    session: () => {
      sessionAsked = true;
      return session;
    },
  });
  expectSafeDiagnostic(result).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(reader.calls).toEqual([]);
  expect(sessionAsked).toBe(false);
  for (const key of keys) expect(store.account(key).runs).toEqual([]);
  expect(store.login.session).toBeNull();
});

test('a halted login answers authHalted without reading', async () => {
  const store = threeAccounts();
  store.login.authHalted = true;
  const reader = scriptedReader({});
  const result = await syncLogin(store, loginKey, reads, reader);
  expectSafeDiagnostic(result).toEqual({ kind: 'authHalted' });
  expect(reader.calls).toEqual([]);
  for (const key of keys) expect(store.account(key).runs).toEqual([]);
  expect(store.login.session).toBeNull();
});

test('saves the fresh session when every account failed account-scoped', async () => {
  const store = threeAccounts();
  const answers = Object.fromEntries(keys.map((key) => [key, { kind: 'incomplete', reason: 'accountNotFound' } as const]));
  const result = await syncLogin(store, loginKey, reads, scriptedReader(answers, 'fresh-session'));
  expect(synced(result)).toEqual(keys.map((key) => [key, 'incomplete', 'accountNotFound']));
  expect(store.login).toMatchObject({ authHalted: false, session: 'fresh-session' });
  for (const key of keys) expect(store.state(key).committed).toBeNull();
});

test('a busy login reads nothing', async () => {
  const store = threeAccounts();
  const other = store.reopen();
  const reader = scriptedReader({});
  const result = await store.withLogin(loginKey, () => syncLogin(other, loginKey, reads, reader));
  expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'busy' });
  expect(reader.calls).toEqual([]);
});

test('a store refusal of the login passes through without a read', async () => {
  const store = threeAccounts();
  const reader = scriptedReader({});
  const result = await syncLogin(store, '12030000', reads, reader);
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expect(reader.calls).toEqual([]);
});

test('accountScopedReasons holds exactly the account-scoped reasons', () => {
  expect([...accountScopedReasons].sort()).toEqual([...expectedScoped].sort());
  for (const reason of accountScopedReasons) expect(failureReasons).toContain(reason);
});

test.each([...expectedScoped])('%s on the second account still reads the third account', async (reason) => {
  const store = threeAccounts();
  const reader = scriptedReader({ [extra.accountKey]: { kind: 'incomplete', reason } });
  const result = await syncLogin(store, loginKey, reads, reader);
  expect(synced(result)).toEqual([
    [giro.accountKey, 'complete', null],
    [extra.accountKey, 'incomplete', reason],
    [savings.accountKey, 'complete', null],
  ]);
  expect(store.state(extra.accountKey).committed).toBeNull();
});

const withReason = {
  incomplete: (reason: FailureReason): SyncResult => ({ kind: 'incomplete', reason }),
  failed: (reason: FailureReason): SyncResult => ({ kind: 'failed', reason }),
  ambiguous: (reason: FailureReason): SyncResult => ({ kind: 'ambiguous', reason }),
  deliveryFailed: (reason: FailureReason): SyncResult => ({ kind: 'deliveryFailed', reason }),
  actionRequired: (reason: FailureReason): SyncResult => ({ kind: 'actionRequired', reason }),
  recoveryRequired: (reason: FailureReason): SyncResult => ({ kind: 'recoveryRequired', reason }),
};
const continuingKinds = ['incomplete', 'failed', 'ambiguous', 'deliveryFailed'] as const;
const stoppingKinds = ['actionRequired', 'recoveryRequired'] as const;
const reasonTable = failureReasons.flatMap((reason) => [
  ...continuingKinds.map((kind) => [kind, reason, expectedScoped.includes(reason)] as const),
  ...stoppingKinds.map((kind) => [kind, reason, false] as const),
]);

test.each(reasonTable)('continuesAfter %s %s is %p', (kind, reason, expected) => {
  expect(continuesAfter(withReason[kind](reason))).toBe(expected);
});

const stopping: readonly SyncResult[] = [
  { kind: 'busy' },
  { kind: 'authHalted' },
  { kind: 'authHalted', reason: 'loginRejected' },
  { kind: 'authHalted', reason: 'initializationRefused' },
  { kind: 'authHalted', reason: 'loginReplyUnreadable' },
];

test('continuesAfter is true for complete and false for busy and authHalted', () => {
  const done: SyncResult = {
    kind: 'complete',
    added: 0,
    bookings: [],
    newBookings: [],
    balance: { kind: 'booked', amountMinor: 0n, currency: 'EUR', observedAt: '2026-01-31T00:00:00.000Z' },
    pending: [],
    closingBalance: { day: '2026-01-31', amountMinor: 0n, currency: 'EUR' },
  };
  expect(continuesAfter(done)).toBe(true);
  for (const result of stopping) expect(continuesAfter(result)).toBe(false);
});

test('syncs the several-accounts fake through one ING connection with one synchronization', async () => {
  const ingAccounts = [{ accountKey: fakeIng.accountKey, iban: fakeIng.iban }, fakeExtraAccounts.listed, fakeExtraAccounts.discovered];
  const store = new MemoryAccountStore(ingAccounts.map((account) => ({ ...account, bankCode: loginKey, currency: 'EUR' })));
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection(
    { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin, accounts: ingAccounts },
    bank.exchange,
    fakeNow,
  );
  const ingKeys = ingAccounts.map((account) => account.accountKey);
  const result = await syncLogin(
    store,
    loginKey,
    ingKeys.map((accountKey) => ({ accountKey, from: fakeWindow.from, to: fakeWindow.to })),
    connection,
  );
  expect(synced(result)).toEqual(ingKeys.map((key) => [key, 'complete', null]));
  if (result.kind !== 'synced') return;
  expect(result.accounts.map(({ result: outcome }) => (outcome.kind === 'complete' ? outcome.balance.amountMinor : null))).toEqual([
    8000n,
    4300n,
    4400n,
  ]);
  for (const key of ingKeys) expect(store.state(key).committed?.through).toBe(fakeWindow.to);
  expect(bank.seen.filter((request) => request === 'HKSYN')).toEqual(['HKSYN']);
  expect(bank.seen.filter((request) => request === 'HKSPA')).toEqual(['HKSPA']);
  const saved = connection.session();
  expect(saved).toBeDefined();
  expect(store.login).toMatchObject({ authHalted: false, session: saved });
});

// Payer text wrapped every 65 columns so that two lines start like balanced entries (layout A of the #72 audit's probe).
const fixtureDescription = ':86:106?00Kartenzahlung?20EREF+NOTPROVIDED\r\n?21SVWZ+Fixture shop\r\n?32Fixture merchant';
const wrappedPayerText = [
  ':86:166?00GUTSCHRIFT?109310?20EREF+EEEEEEEEEEEEEEEEEEEEEE?21EEEEE',
  'E?22SVWZ+Rent January flat 3B f?23ixture Rent January flat 3B?24 ',
  ':61:2601040104C9,NMSCflat ?253B fixture Rent January fla?26t 3B f',
  ':61:2601050105D9,NMSC?30FIXTDEFFXXX?31DE00000000000000000000?32FI',
  'XTURE PAYER',
].join('\r\n');

test('a statement the parser refuses ends only that account, and the login reads its other accounts', async () => {
  const ingAccounts = [{ accountKey: fakeIng.accountKey, iban: fakeIng.iban }, fakeExtraAccounts.listed, fakeExtraAccounts.discovered];
  const store = new MemoryAccountStore(ingAccounts.map((account) => ({ ...account, bankCode: loginKey, currency: 'EUR' })));
  const bank = fakeIngBank('several-accounts');
  const events: DiagnosticEvent[] = [];
  let edits = 0;
  const connection = createIngConnection(
    { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin, accounts: ingAccounts },
    async (url, request) => {
      const reply = await bank.exchange(url, request);
      const firstAccount = reply.includes(':25:50010517/0000000042');
      if (!reply.includes("'HIKAZ:") || !firstAccount || !reply.includes(fixtureDescription)) return reply;
      edits += 1;
      return editFirstBinary(reply, (payload) => changed(payload, fixtureDescription, wrappedPayerText));
    },
    fakeNow,
    (event) => events.push(event),
  );
  const ingKeys = ingAccounts.map((account) => account.accountKey);
  const result = await syncLogin(
    store,
    loginKey,
    ingKeys.map((accountKey) => ({ accountKey, from: fakeWindow.from, to: fakeWindow.to })),
    connection,
  );
  expect(edits).toBeGreaterThan(0);
  expect(synced(result)).toEqual([
    [fakeIng.accountKey, 'incomplete', 'statementUnreadable'],
    [fakeExtraAccounts.listed.accountKey, 'complete', null],
    [fakeExtraAccounts.discovered.accountKey, 'complete', null],
  ]);
  expect(store.state(fakeIng.accountKey).committed).toBeNull();
  for (const key of ingKeys.slice(1)) expect(store.state(key).committed?.through).toBe(fakeWindow.to);
  expect(events).toContainEqual({ kind: 'stage', phase: 'statement', source: 'mt940Entry' });
});
