import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { LoginState, LoginStore } from '../../src/banking/account-store';
import type { StoreAccount } from '../../src/banking/account-store-checks';
import type { DepotStore, StoreDepot } from '../../src/banking/depot-store';
import { type DepotOutcome, type DepotReader, syncDepots } from '../../src/banking/depot-sync';
import { fakeDepot, fakeDepotStatement, fakeIng, fakeIngBank, fakeNow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { createIngConnection } from '../../src/banking/fints/ing-connection';
import type { DepotHolding, DepotReadResult, DepotStatement, FailureReason } from '../../src/banking/fints/types';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { PostgresDepotStore } from '../../src/storage/postgres-depot-store';
import { expectNoCanaries } from '../fixtures/canaries';
import { MemoryAccountStore } from '../fixtures/memory-account-store';
import { MemoryDepotStore } from '../fixtures/memory-depot-store';
import { account, counts, newKey, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const loginKey = '50010517';
const oldSession = 'fixture-old-session';
const newSession = 'fixture-new-session';
const keys = ['first-depot', 'second-depot', 'third-depot'] as const;
const configured = keys.map((depotKey, index) => ({ depotKey, bankCode: loginKey, depotNumber: `${index + 1}` }));
const second: DepotStatement = { statementDate: '2026-01-30', holdings: [] };
const complete = (statement: DepotStatement = fakeDepotStatement): DepotReadResult => ({
  kind: 'complete',
  statement,
  session: newSession,
});
const json = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item));

function describeState({ authHalted, session }: LoginState): string {
  return `{${authHalted},${session}}`;
}

function memoryLogin(): MemoryAccountStore {
  const store = new MemoryAccountStore([], undefined, undefined, loginKey);
  store.login.session = oldSession;
  store.login.sessionKey = 'memory-session-key';
  return store;
}

function loginRow(store: MemoryAccountStore) {
  const { authHalted, session, journalOpen } = store.login;
  return { authHalted, session, journalOpen };
}

function recordedLogin(store: MemoryAccountStore, calls: string[]): LoginStore {
  return {
    withLogin: (key, op) => {
      calls.push(`withLogin ${key}`);
      return store.withLogin(key, (tx) =>
        op({
          state: tx.state,
          interrupted: tx.interrupted,
          openJournal: async () => {
            calls.push('openJournal');
            await tx.openJournal();
          },
          commit: (next) => {
            calls.push(`commit ${describeState(next)}`);
            return tx.commit(next);
          },
          saveSession: (session) => {
            calls.push('saveSession');
            return tx.saveSession(session);
          },
        }),
      );
    },
    resetAuth: (key, options) => store.resetAuth(key, options),
    recoverInterruptedRun: (key, acknowledgement) => store.recoverInterruptedRun(key, acknowledgement),
  };
}

function recordedDepots(store: MemoryDepotStore, calls: string[]): DepotStore {
  return {
    saveDepotStatement: (depotKey, statement) => {
      calls.push(`save ${depotKey}`);
      return store.saveDepotStatement(depotKey, statement);
    },
  };
}

function scriptedReader(results: Record<string, unknown>, calls: string[], login: MemoryAccountStore, session?: string): DepotReader {
  return {
    readDepot: async (depotKey, previousSession) => {
      calls.push(`read ${depotKey} ${previousSession ?? 'none'} journal=${login.login.journalOpen}`);
      if (!(depotKey in results)) throw new Error('unscripted depot');
      const result = results[depotKey];
      if (result instanceof Error) throw result;
      return result as DepotReadResult;
    },
    session: () => session,
  };
}

function setup(results: Record<string, unknown>, session: string | null = newSession) {
  const calls: string[] = [];
  const login = memoryLogin();
  const depots = new MemoryDepotStore(configured);
  const reader = scriptedReader(results, calls, login, session ?? undefined);
  const run = (depotKeys: readonly string[] = keys) =>
    syncDepots(recordedLogin(login, calls), recordedDepots(depots, calls), loginKey, depotKeys, reader);
  return { calls, login, depots, run };
}

const reads = (...depotKeys: string[]) => depotKeys.map((key) => `read ${key} ${oldSession} journal=true`);

const share = fakeDepotStatement.holdings[0] as DepotHolding;
const bond = fakeDepotStatement.holdings[1] as DepotHolding;

function statementWithHolding(change: Record<string, unknown>, remove: readonly string[] = []): unknown {
  const holding: Record<string, unknown> = { ...share, ...change };
  for (const key of remove) delete holding[key];
  return { ...fakeDepotStatement, holdings: [holding, bond] };
}

function statementWith(change: Record<string, unknown>, remove: readonly string[] = []): unknown {
  const statement: Record<string, unknown> = { ...fakeDepotStatement, ...change };
  for (const key of remove) delete statement[key];
  return statement;
}

test('reads and saves every depot in order, then commits the new session and closes the journal', async () => {
  const { calls, login, depots, run } = setup({
    'first-depot': complete(),
    'second-depot': complete(second),
    'third-depot': complete(),
  });
  const result = await run();
  expect(result).toEqual({
    kind: 'synced',
    depots: [
      { depotKey: 'first-depot', result: { kind: 'saved', statement: fakeDepotStatement } },
      { depotKey: 'second-depot', result: { kind: 'saved', statement: second } },
      { depotKey: 'third-depot', result: { kind: 'saved', statement: fakeDepotStatement } },
    ],
  });
  expect(calls).toEqual([
    `withLogin ${loginKey}`,
    'openJournal',
    ...reads('first-depot'),
    'save first-depot',
    ...reads('second-depot'),
    'save second-depot',
    ...reads('third-depot'),
    'save third-depot',
    `commit {false,${newSession}}`,
  ]);
  expect(loginRow(login)).toEqual({ authHalted: false, session: newSession, journalOpen: false });
  expect(depots.saved('first-depot')).toEqual([fakeDepotStatement]);
  expect(depots.saved('second-depot')).toEqual([second]);
});

test('reads without a session when none is saved', async () => {
  const { calls, login, run } = setup({ 'first-depot': complete() });
  login.login.session = null;
  login.login.sessionKey = null;
  await run(['first-depot']);
  expect(calls).toContain('read first-depot none journal=true');
});

test.each([
  'accountNotFound',
  'accountNotSupported',
  'ordersUnavailable',
  'statementAccountMismatch',
  'statementSequenceBroken',
  'depotInvalid',
  'depotIncomplete',
] as const)('an incomplete or failed read with %p continues with the next depot', async (reason) => {
  for (const failure of [
    { kind: 'incomplete', reason },
    { kind: 'failed', authRejected: false, reason },
  ] as const) {
    const { calls, login, depots, run } = setup({ 'first-depot': complete(), 'second-depot': failure, 'third-depot': complete(second) });
    const result = await run();
    expect(result).toEqual({
      kind: 'synced',
      depots: [
        { depotKey: 'first-depot', result: { kind: 'saved', statement: fakeDepotStatement } },
        { depotKey: 'second-depot', result: failure },
        { depotKey: 'third-depot', result: { kind: 'saved', statement: second } },
      ],
    });
    expect(calls.filter((call) => call.startsWith('read'))).toEqual(reads('first-depot', 'second-depot', 'third-depot'));
    expect(depots.saved('second-depot')).toEqual([]);
    expect(depots.saved('third-depot')).toEqual([second]);
    expect(loginRow(login)).toEqual({ authHalted: false, session: newSession, journalOpen: false });
  }
});

test.each([
  [{ kind: 'failed', authRejected: false, reason: 'transportFailed' }],
  [{ kind: 'incomplete', reason: 'replyMalformed' }],
  [{ kind: 'incomplete', reason: 'unexpectedError' }],
  [{ kind: 'actionRequired', reason: 'approvalRequired' }],
  [{ kind: 'actionRequired', reason: 'depotInvalid' }],
] as const)('%p stops the run and leaves the rest unread', async (failure) => {
  const { calls, login, depots, run } = setup({ 'first-depot': complete(), 'second-depot': failure }, null);
  const result = await run();
  expect(result).toEqual({
    kind: 'synced',
    depots: [
      { depotKey: 'first-depot', result: { kind: 'saved', statement: fakeDepotStatement } },
      { depotKey: 'second-depot', result: failure },
      { depotKey: 'third-depot', result: { kind: 'notRead' } },
    ],
  });
  expect(calls.filter((call) => call.startsWith('read'))).toEqual(reads('first-depot', 'second-depot'));
  expect(calls.at(-1)).toBe(`commit {false,${oldSession}}`);
  expect(depots.saved('first-depot')).toEqual([fakeDepotStatement]);
  expect(depots.saved('third-depot')).toEqual([]);
  expect(loginRow(login)).toEqual({ authHalted: false, session: oldSession, journalOpen: false });
});

test('a rejected login halts the login with the loaded session, and the next run is refused before any read', async () => {
  const refused: DepotReadResult = { kind: 'failed', authRejected: true, reason: 'loginRejected' };
  const { calls, login, depots, run } = setup({ 'first-depot': refused, 'second-depot': complete() });
  const result = await run();
  expect(result).toEqual({
    kind: 'synced',
    depots: [
      { depotKey: 'first-depot', result: refused },
      { depotKey: 'second-depot', result: { kind: 'notRead' } },
      { depotKey: 'third-depot', result: { kind: 'notRead' } },
    ],
  });
  expect(calls).toEqual([`withLogin ${loginKey}`, 'openJournal', ...reads('first-depot'), `commit {true,${oldSession}}`]);
  expect(loginRow(login)).toEqual({ authHalted: true, session: oldSession, journalOpen: false });
  calls.length = 0;
  expect(await run()).toEqual({ kind: 'authHalted' });
  expect(calls).toEqual([`withLogin ${loginKey}`]);
  expect(depots.saved('second-depot')).toEqual([]);
});

test('an interrupted login is refused before the journal and any read', async () => {
  const { calls, login, run } = setup({ 'first-depot': complete() });
  login.login.journalOpen = true;
  expect(await run()).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(calls).toEqual([`withLogin ${loginKey}`]);
  expect(loginRow(login)).toEqual({ authHalted: false, session: oldSession, journalOpen: true });
});

test('a halted login is refused before the journal and any read', async () => {
  const { calls, login, run } = setup({ 'first-depot': complete() });
  login.login.authHalted = true;
  expect(await run()).toEqual({ kind: 'authHalted' });
  expect(calls).toEqual([`withLogin ${loginKey}`]);
  expect(loginRow(login)).toEqual({ authHalted: true, session: oldSession, journalOpen: false });
});

test.each(['stateWriteFailed', 'deliveryFailed', 'accountKeyMismatch'] as const)(
  'a store refusal (%p) is a delivery failure of that depot and the run continues',
  async (reason: FailureReason) => {
    const { calls, login, depots, run } = setup({ 'first-depot': complete(), 'second-depot': complete(second), 'third-depot': complete() });
    depots.failNextSave(reason);
    const result = await run();
    expect(result).toEqual({
      kind: 'synced',
      depots: [
        { depotKey: 'first-depot', result: { kind: 'deliveryFailed', reason } },
        { depotKey: 'second-depot', result: { kind: 'saved', statement: second } },
        { depotKey: 'third-depot', result: { kind: 'saved', statement: fakeDepotStatement } },
      ],
    });
    expect(calls.filter((call) => call.startsWith('save'))).toEqual(['save first-depot', 'save second-depot', 'save third-depot']);
    expect(depots.saved('first-depot')).toEqual([]);
    expect(loginRow(login)).toEqual({ authHalted: false, session: newSession, journalOpen: false });
  },
);

test('a statement with private text in a control character ends that depot before the store and stops the run', async () => {
  const forged = { ...fakeDepotStatement, holdings: [{ ...fakeDepotStatement.holdings[0], name: `${privateCanary}\n` }] } as DepotStatement;
  const { calls, depots, run } = setup({
    'first-depot': complete(forged),
    'second-depot': complete(second),
    'unknown-depot': complete(),
  });
  const result = await run(['first-depot', 'second-depot', 'unknown-depot']);
  expect(result).toEqual({
    kind: 'synced',
    depots: [
      { depotKey: 'first-depot', result: { kind: 'incomplete', reason: 'readResultInvalid' } },
      { depotKey: 'second-depot', result: { kind: 'notRead' } },
      { depotKey: 'unknown-depot', result: { kind: 'notRead' } },
    ],
  });
  expect(calls.filter((call) => call.startsWith('save'))).toEqual([]);
  expect(depots.saved('first-depot')).toEqual([]);
  expectNoCanaries(json(result), '');
});

test('a depot key the store does not know is a delivery failure and the run continues', async () => {
  const { depots, run } = setup({ 'unknown-depot': complete(), 'second-depot': complete(second) });
  const result = await run(['unknown-depot', 'second-depot']);
  expect(result).toMatchObject({
    kind: 'synced',
    depots: [
      { depotKey: 'unknown-depot', result: { kind: 'deliveryFailed', reason: 'accountKeyMismatch' } },
      { depotKey: 'second-depot', result: { kind: 'saved' } },
    ],
  });
  expect(depots.saved('second-depot')).toEqual([second]);
});

test('a reader that throws ends the run as the store maps it, and the next run requires recovery', async () => {
  const { calls, login, depots, run } = setup({
    'first-depot': complete(),
    'second-depot': new Error(privateCanary),
    'third-depot': complete(),
  });
  const result = await run();
  expect(result).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  expectNoCanaries(json(result), '');
  expect(calls).toEqual([`withLogin ${loginKey}`, 'openJournal', ...reads('first-depot'), 'save first-depot', ...reads('second-depot')]);
  expect(depots.saved('first-depot')).toEqual([fakeDepotStatement]);
  expect(depots.saved('third-depot')).toEqual([]);
  expect(loginRow(login)).toEqual({ authHalted: false, session: oldSession, journalOpen: true });
  calls.length = 0;
  expect(await run()).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(calls).toEqual([`withLogin ${loginKey}`]);
});

const throwingKind = Object.defineProperty({}, 'kind', {
  get() {
    throw new Error(privateCanary);
  },
});

test.each([
  ['no object', null],
  ['a bare kind', 'complete'],
  ['an unknown kind', { kind: 'skipped', reason: 'depotInvalid' }],
  ['a kind getter that throws', throwingKind],
  ['an incomplete read without reason', { kind: 'incomplete' }],
  ['an unknown reason', { kind: 'incomplete', reason: 'depotVanished' }],
  ['private text as reason', { kind: 'incomplete', reason: privateCanary }],
  ['an action without a known reason', { kind: 'actionRequired', reason: 7 }],
  ['a failure without authRejected', { kind: 'failed', reason: 'depotInvalid' }],
  ['a failure with a text authRejected', { kind: 'failed', authRejected: 'false', reason: 'depotInvalid' }],
  ['a rejected login with a transport reason', { kind: 'failed', authRejected: true, reason: 'transportFailed' }],
  ['a rejected login with a depot reason', { kind: 'failed', authRejected: true, reason: 'depotInvalid' }],
  ['a complete read without session', { kind: 'complete', statement: fakeDepotStatement }],
  ['a complete read with an empty session', { kind: 'complete', statement: fakeDepotStatement, session: '' }],
  ['a complete read with a spaced session', { kind: 'complete', statement: fakeDepotStatement, session: 'a b' }],
  ['a complete read without statement', { kind: 'complete', session: newSession }],
  ['a statement that is no object', { kind: 'complete', statement: 'statement', session: newSession }],
  ['a statement with a text date', { kind: 'complete', statement: { ...second, statementDate: '31.01.2026' }, session: newSession }],
  ['a statement with unknown fields', { kind: 'complete', statement: { ...second, detail: privateCanary }, session: newSession }],
  ['a statement with holdings that are no list', { kind: 'complete', statement: { ...second, holdings: {} }, session: newSession }],
  [
    'a statement with a holding value in another currency',
    {
      kind: 'complete',
      statement: {
        ...fakeDepotStatement,
        holdings: [{ ...fakeDepotStatement.holdings[0], value: { amountMinor: 447500n, currency: 'USD' } }],
      },
      session: newSession,
    },
  ],
  [
    'a statement with a decimal written with a comma',
    {
      kind: 'complete',
      statement: { ...fakeDepotStatement, holdings: [{ ...fakeDepotStatement.holdings[0], quantity: '50,0' }] },
      session: newSession,
    },
  ],
  [
    'a statement with a total as number',
    { kind: 'complete', statement: { ...second, total: { amountMinor: 1, currency: 'EUR' } }, session: newSession },
  ],
] as const)('a malformed read result (%s) ends that depot as readResultInvalid and stops the run', async (_name, malformed) => {
  await expectReadInvalid(malformed);
});

async function expectReadInvalid(malformed: unknown) {
  const { calls, login, depots, run } = setup({ 'first-depot': complete(), 'second-depot': malformed, 'third-depot': complete() }, null);
  const result = await run();
  expect(result).toEqual({
    kind: 'synced',
    depots: [
      { depotKey: 'first-depot', result: { kind: 'saved', statement: fakeDepotStatement } },
      { depotKey: 'second-depot', result: { kind: 'incomplete', reason: 'readResultInvalid' } },
      { depotKey: 'third-depot', result: { kind: 'notRead' } },
    ],
  });
  expectNoCanaries(json(result), '');
  expect(calls.filter((call) => call.startsWith('read'))).toEqual(reads('first-depot', 'second-depot'));
  expect(calls).not.toContain('save second-depot');
  expect(calls.at(-1)).toBe(`commit {false,${oldSession}}`);
  expect(depots.saved('second-depot')).toEqual([]);
  expect(loginRow(login)).toEqual({ authHalted: false, session: oldSession, journalOpen: false });
}

test('saves the fixture statement, an empty one and holdings with only the required fields or the largest quantity', async () => {
  const minimal: DepotStatement = { statementDate: '2026-01-31', holdings: [{ wkn: 'A0B1C2', quantity: '0', quantityKind: 'units' }] };
  for (const statement of [
    fakeDepotStatement,
    { statementDate: '2026-01-31', holdings: [] },
    minimal,
    statementWithHolding({}, ['wkn']),
    statementWithHolding({}, ['isin']),
    statementWithHolding({ quantity: '123456789012345.1234567891' }),
  ] as DepotStatement[]) {
    const { depots, run } = setup({ 'first-depot': complete(statement) });
    expect(await run(['first-depot'])).toEqual({
      kind: 'synced',
      depots: [{ depotKey: 'first-depot', result: { kind: 'saved', statement } }],
    });
    expect(depots.saved('first-depot')).toEqual([statement]);
  }
});

test.each([
  ['not a record', null],
  ['an array', []],
  ['an unknown statement field', statementWith({ extra: 1 })],
  ['a missing statement date', statementWith({}, ['statementDate'])],
  ['an impossible statement date', statementWith({ statementDate: '2026-02-30' })],
  ['a statement date with a time', statementWith({ statementDate: '2026-01-31T00:00:00Z' })],
  ['holdings that are not an array', statementWith({ holdings: {} })],
  ['a holding that is not a record', statementWith({ holdings: ['holding'] })],
  ['a total in another currency', statementWith({ total: { amountMinor: 1432500n, currency: 'USD' } })],
  ['a total as a number', statementWith({ total: { amountMinor: 1432500, currency: 'EUR' } })],
  ['a total with an unknown field', statementWith({ total: { amountMinor: 1432500n, currency: 'EUR', extra: 1 } })],
  ['a total beyond bigint storage', statementWith({ total: { amountMinor: 2n ** 63n, currency: 'EUR' } })],
  ['an unknown holding field', statementWithHolding({ extra: 'x' })],
  ['neither ISIN nor WKN', statementWithHolding({}, ['isin', 'wkn'])],
  ['a lower-case ISIN', statementWithHolding({ isin: 'de0005190003' })],
  ['a short ISIN', statementWithHolding({ isin: 'DE000519000' })],
  ['an ISIN ending in a letter', statementWithHolding({ isin: 'DE000519000X' })],
  ['a five-character WKN', statementWithHolding({ wkn: '51900' })],
  ['a lower-case WKN', statementWithHolding({ wkn: 'a0b1c2' })],
  ['a name with a control character', statementWithHolding({ name: 'BMW\nAG' })],
  ['a name that is not text', statementWithHolding({ name: 5 })],
  ['a missing quantity', statementWithHolding({}, ['quantity'])],
  ['a quantity with a trailing zero', statementWithHolding({ quantity: '50.0' })],
  ['a quantity with a comma', statementWithHolding({ quantity: '50,5' })],
  ['a negative quantity', statementWithHolding({ quantity: '-50' })],
  ['a quantity as a number', statementWithHolding({ quantity: 50 })],
  ['an unknown quantity kind', statementWithHolding({ quantityKind: 'pieces' })],
  ['an unknown price kind', statementWithHolding({ price: { kind: 'yield', value: '1' } })],
  ['a price with a non-canonical value', statementWithHolding({ price: { kind: 'amount', value: '089.5', currency: 'EUR' } })],
  ['an amount price without currency', statementWithHolding({ price: { kind: 'amount', value: '89.5' } })],
  ['an amount price with a bad currency', statementWithHolding({ price: { kind: 'amount', value: '89.5', currency: 'eur' } })],
  ['a percent price with a currency', statementWithHolding({ price: { kind: 'percent', value: '98.5', currency: 'EUR' } })],
  ['an impossible price date', statementWithHolding({ priceDate: '2026-13-01' })],
  ['a value in another currency', statementWithHolding({ value: { amountMinor: 447500n, currency: 'USD' } })],
  ['a value as a string', statementWithHolding({ value: { amountMinor: '447500', currency: 'EUR' } })],
  ['a value beyond bigint storage', statementWithHolding({ value: { amountMinor: -(2n ** 63n) - 1n, currency: 'EUR' } })],
  ['an acquisition price with a trailing zero', statementWithHolding({ acquisitionPrice: { value: '81.250', currency: 'EUR' } })],
  ['an acquisition price with a two-letter currency', statementWithHolding({ acquisitionPrice: { value: '81.25', currency: 'EU' } })],
  [
    'an acquisition price with an unknown field',
    statementWithHolding({ acquisitionPrice: { value: '81.25', currency: 'EUR', kind: 'x' } }),
  ],
] as const)('a statement with %s ends that depot as readResultInvalid and stops the run', async (_label, statement) => {
  await expectReadInvalid({ kind: 'complete', statement, session: newSession });
});

test('a read result keeps only its known fields', async () => {
  const { depots, run } = setup({
    'first-depot': { kind: 'incomplete', reason: 'depotInvalid', detail: privateCanary },
    'second-depot': { ...complete(second), extra: privateCanary },
  });
  const result = await run(['first-depot', 'second-depot']);
  expect(result).toEqual({
    kind: 'synced',
    depots: [
      { depotKey: 'first-depot', result: { kind: 'incomplete', reason: 'depotInvalid' } },
      { depotKey: 'second-depot', result: { kind: 'saved', statement: second } },
    ],
  });
  expectNoCanaries(json(result), '');
  expect(depots.saved('second-depot')).toEqual([second]);
});

test.each(['initializationRefused', 'loginReplyUnreadable'] as const)('a rejected login with %p halts the login', async (reason) => {
  const refused: DepotReadResult = { kind: 'failed', authRejected: true, reason };
  const { login, run } = setup({ 'first-depot': refused });
  expect(await run()).toEqual({
    kind: 'synced',
    depots: [
      { depotKey: 'first-depot', result: refused },
      { depotKey: 'second-depot', result: { kind: 'notRead' } },
      { depotKey: 'third-depot', result: { kind: 'notRead' } },
    ],
  });
  expect(loginRow(login)).toEqual({ authHalted: true, session: oldSession, journalOpen: false });
});

test('a failing final commit reports its reason and leaves the journal open for recovery', async () => {
  const { login, depots, run } = setup({ 'first-depot': complete() });
  login.failNextCommit();
  expect(await run(['first-depot'])).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  expect(depots.saved('first-depot')).toEqual([fakeDepotStatement]);
  expect(loginRow(login)).toEqual({ authHalted: false, session: oldSession, journalOpen: true });
});

test('runs the real ING connection against the synthetic depot and saves its statement', async () => {
  const bank = fakeIngBank('depot');
  const connection = createIngConnection(
    {
      productId: fakeIng.productId,
      userId: fakeIng.userId,
      pin: fakeIng.pin,
      accounts: [{ accountKey: fakeIng.accountKey, iban: fakeIng.iban }],
      depots: [fakeDepot],
    },
    bank.exchange,
    fakeNow,
  );
  const login = new MemoryAccountStore([], undefined, undefined, loginKey);
  const depots = new MemoryDepotStore([{ depotKey: fakeDepot.depotKey, bankCode: loginKey, depotNumber: fakeDepot.depotNumber }]);
  const result = await syncDepots(login, depots, loginKey, [fakeDepot.depotKey], connection);
  expect(result).toEqual({
    kind: 'synced',
    depots: [{ depotKey: fakeDepot.depotKey, result: { kind: 'saved', statement: fakeDepotStatement } }],
  });
  expect(depots.saved(fakeDepot.depotKey)).toEqual([fakeDepotStatement]);
  expect(loginRow(login)).toEqual({ authHalted: false, session: connection.session() ?? 'missing', journalOpen: false });
  expect(json(result)).not.toContain(privateCanary);
});

const lockBound = 20_000;
const pgSession = 'fixture-depot-session';
const depotKeys = ['postgres-first-depot', 'postgres-second-depot'] as const;
const pgConfigured: readonly StoreDepot[] = depotKeys.map((depotKey, index) => ({
  depotKey,
  bankCode: loginKey,
  depotNumber: `000000004${index + 1}`,
}));
const pgSaved: readonly DepotOutcome[] = depotKeys.map((depotKey) => ({
  depotKey,
  result: { kind: 'saved', statement: fakeDepotStatement },
}));
const noBankData = { bookings: 0, snapshots: 0, states: 0, runs: 0, open: 0 };

interface Run {
  readonly db: Database;
  readonly sql: SQL;
  readonly sync: () => ReturnType<typeof syncDepots>;
  readonly journal: boolean[];
}

async function journalOpen(sql: SQL): Promise<boolean> {
  const rows: { open: boolean }[] = await sql`select run_started_at is not null as open from bank_logins where login_key = ${loginKey}`;
  return rows.length === 1 && rows[0]?.open === true;
}

function journalReader(sql: SQL, journal: boolean[]): DepotReader {
  return {
    readDepot: async () => {
      journal.push(await journalOpen(sql));
      return { kind: 'complete', statement: fakeDepotStatement, session: pgSession };
    },
    session: () => pgSession,
  };
}

async function withDepotRun(accounts: readonly StoreAccount[], run: (context: Run) => Promise<void>): Promise<void> {
  const key = await newKey();
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, async (sql) => {
        const journal: boolean[] = [];
        const logins = new PostgresAccountStore(db, key, accounts, { loginKey, bankCode: loginKey });
        const depots = new PostgresDepotStore(db, loginKey, pgConfigured);
        const sync = () => syncDepots(logins, depots, loginKey, depotKeys, journalReader(sql, journal));
        await run({ db, sql, sync, journal });
      });
    } finally {
      await closeDatabase(db);
    }
  });
}

async function depotCounts(sql: SQL) {
  const [row]: { depots: number; statements: number; holdings: number; pending: number }[] = await sql`
    select (select count(*)::int from depots) as depots,
      (select count(*)::int from depot_statements) as statements,
      (select count(*)::int from depot_holdings) as holdings,
      (select count(*)::int from pending_bookings) as pending`;
  return row;
}

async function pgLoginRow(sql: SQL) {
  const [row]: { auth_halted: boolean; sealed: boolean; journal: boolean }[] = await sql`
    select auth_halted, session_ciphertext is not null as sealed, run_started_at is not null as journal
    from bank_logins where login_key = ${loginKey}`;
  return row;
}

describe.skipIf(!databaseAvailable)('depot sync against PostgreSQL', () => {
  test.each([
    ['no accounts', []],
    ['one account', [account]],
  ] as const)(
    'saves both depots under the login with %s, keeps the journal open only while reading and runs again',
    async (_name, accounts) => {
      await withDepotRun(accounts, async ({ sql, sync, journal }) => {
        expect(await sync()).toEqual({ kind: 'synced', depots: pgSaved });
        expect(journal).toEqual([true, true]);
        expect(await pgLoginRow(sql)).toEqual({ auth_halted: false, sealed: true, journal: false });
        expect(await depotCounts(sql)).toEqual({ depots: 2, statements: 2, holdings: 4, pending: 0 });
        expect(await counts(sql)).toEqual(noBankData);
        expect(await sync()).toEqual({ kind: 'synced', depots: pgSaved });
        expect(journal).toEqual([true, true, true, true]);
        expect(await pgLoginRow(sql)).toEqual({ auth_halted: false, sealed: true, journal: false });
        expect(await depotCounts(sql)).toEqual({ depots: 2, statements: 4, holdings: 8, pending: 0 });
        expect(await counts(sql)).toEqual(noBankData);
      });
    },
    lockBound,
  );

  test(
    'a journal that cannot open ends the run before any read, and the next run reads',
    async () => {
      await withDepotRun([], async ({ sql, sync, journal }) => {
        await sql.unsafe(`create function refuse_journal() returns trigger language plpgsql as $$
          begin raise exception 'journal refused'; end $$`);
        await sql.unsafe(`create trigger refuse_journal before update on bank_logins for each row
          when (old.run_started_at is null and new.run_started_at is not null) execute function refuse_journal()`);
        expect(await sync()).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
        expect(journal).toEqual([]);
        expect(await pgLoginRow(sql)).toEqual({ auth_halted: false, sealed: false, journal: false });
        expect(await depotCounts(sql)).toEqual({ depots: 0, statements: 0, holdings: 0, pending: 0 });
        await sql.unsafe('drop trigger refuse_journal on bank_logins');
        expect(await sync()).toEqual({ kind: 'synced', depots: pgSaved });
        expect(journal).toEqual([true, true]);
      });
    },
    lockBound,
  );
});
