import { expect, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import { fakeExtraAccounts, fakeIng, fakeIngBank, fakeNow, fakeWindow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { createIngConnection, type IngLoginProfile } from '../../src/banking/fints/ing-connection';
import { createIngReader, ingBankCode } from '../../src/banking/fints/ing-reader';
import { ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import type { ReadResult } from '../../src/banking/fints/types';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import { dialogsOf } from '../fixtures/sync-dialog';

const giro = { accountKey: fakeIng.accountKey, iban: fakeIng.iban };
const login = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin };
const severalProfile: IngLoginProfile = { ...login, accounts: [giro, fakeExtraAccounts.listed, fakeExtraAccounts.discovered] };
const keys = severalProfile.accounts.map((account) => account.accountKey);
const windowFor = (accountKey: string) => ({ ...fakeWindow, accountKey });
const systemId = 'FAKE-ING-SYSTEM';
const binding = (fields: readonly string[]) => new Bun.CryptoHasher('sha256').update(JSON.stringify(fields)).digest('hex');
const token = (version: number, system: string, loginKey = ingBankCode, userId = fakeIng.userId, productId = fakeIng.productId) =>
  JSON.stringify([version, system, binding([ingFinTsUrl, loginKey, userId, productId, system])]);
const invalidSession = { kind: 'failed', authRejected: false, reason: 'invalidSession' } as const;
const invalidProfile = { kind: 'failed', authRejected: false, reason: 'invalidProfile' } as const;

function amountsOf(result: ReadResult) {
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return [];
  return [...result.bookings.map((booking) => booking.amountMinor), result.balance.amountMinor];
}

async function readAll(connection: ReturnType<typeof createIngConnection>, session?: string) {
  const results: ReadResult[] = [];
  for (const key of keys) results.push(await connection.readAccount(key, windowFor(key), session));
  return results;
}

const ingIban = (number: number) => {
  const bban = `50010517${String(number).padStart(10, '0')}`;
  return `DE${String(98n - (BigInt(`${bban}131400`) % 97n)).padStart(2, '0')}${bban}`;
};
const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ accountKey: `fixture-${index}`, iban: ingIban(index + 1) }));

test('a read writes a version 2 session bound to the URL, login key, user, product and system ID, without private values', async () => {
  const connection = createIngConnection(severalProfile, fakeIngBank('several-accounts').exchange, fakeNow);
  expect(connection.session()).toBeUndefined();
  const result = await connection.readAccount(giro.accountKey, fakeWindow);
  const session = connection.session();
  expect(result).toMatchObject({ kind: 'complete', session });
  expect(session).toBe(token(2, systemId));
  for (const privateValue of [
    fakeIng.pin,
    fakeIng.userId,
    fakeIng.productId,
    fakeIng.iban,
    fakeExtraAccounts.discovered.iban,
    privateCanary,
  ]) {
    expect(session).not.toContain(privateValue);
  }
});

test('a second connection started with the first session logs in without synchronization', async () => {
  const first = createIngConnection(severalProfile, fakeIngBank('several-accounts').exchange, fakeNow);
  await readAll(first);
  const session = first.session();
  expect(session).toBeDefined();
  const bank = fakeIngBank('several-accounts');
  const second = createIngConnection(severalProfile, bank.exchange, fakeNow);
  const results = await readAll(second, session);
  expect(results.map((result) => result.kind)).toEqual(['complete', 'complete', 'complete']);
  expect(bank.seen).not.toContain('HKSYN');
  expect(bank.synchronizedIds).toEqual(['FAKE-ING-SYSTEM']);
  expect(second.session()).toBe(session);
});

test('accepts the session the connection now holds on a later account', async () => {
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection(severalProfile, bank.exchange, fakeNow);
  expect((await connection.readAccount(giro.accountKey, fakeWindow)).kind).toBe('complete');
  const held = connection.session();
  const later = await connection.readAccount(fakeExtraAccounts.listed.accountKey, windowFor(fakeExtraAccounts.listed.accountKey), held);
  expect(later.kind).toBe('complete');
});

test('binds the session to the login, not to one account', async () => {
  const source = createIngConnection(severalProfile, fakeIngBank('several-accounts').exchange, fakeNow);
  await source.readAccount(giro.accountKey, fakeWindow);
  const session = source.session();
  const bank = fakeIngBank('several-accounts');
  const single = createIngConnection({ ...severalProfile, accounts: [fakeExtraAccounts.listed] }, bank.exchange, fakeNow);
  const key = fakeExtraAccounts.listed.accountKey;
  expect(await single.readAccount(key, windowFor(key), session)).toMatchObject({ kind: 'complete', session });
  expect(bank.seen).not.toContain('HKSYN');
});

test.each([
  ['a version 1 token', token(1, systemId)],
  ['a version 3 token', token(3, systemId)],
  ['a token bound to another login key', token(2, systemId, '12345678')],
  ['a token bound to another user', token(2, systemId, ingBankCode, 'other-synthetic-user')],
  ['a token bound to another product', token(2, systemId, ingBankCode, fakeIng.userId, 'OTHER-SYNTHETIC-PRODUCT')],
  ['a token with an altered system ID', token(2, systemId).replace(systemId, 'ALTERED-SYSTEM')],
  ['a token for the zero system ID', token(2, '0')],
  ['an oversized token', 'x'.repeat(161)],
  ['text that is not JSON', privateCanary],
  ['an empty list', '[]'],
  ['a number', 7],
] as const)('refuses %s before any request', async (_name, session) => {
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection(severalProfile, bank.exchange, fakeNow);
  expectSafeDiagnostic(await connection.readAccount(giro.accountKey, fakeWindow, session as string)).toEqual(invalidSession);
  expectSafeDiagnostic(await connection.listAccounts(session as string)).toEqual(invalidSession);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow, session as string)).toEqual(invalidSession);
  expect(bank.seen).toEqual([]);
  expect(connection.session()).toBeUndefined();
});

test('refuses a mismatched session on the second account without another request', async () => {
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection(severalProfile, bank.exchange, fakeNow);
  expect((await connection.readAccount(giro.accountKey, fakeWindow)).kind).toBe('complete');
  const held = connection.session() ?? '';
  const altered = held.replace('FAKE-ING-SYSTEM', 'ALTERED-SYSTEM');
  expect(altered).not.toBe(held);
  const before = bank.seen.length;
  const key = fakeExtraAccounts.listed.accountKey;
  for (const session of [altered, privateCanary]) {
    expectSafeDiagnostic(await connection.readAccount(key, windowFor(key), session)).toEqual(invalidSession);
    expectSafeDiagnostic(await connection.listAccounts(session)).toEqual(invalidSession);
  }
  expect(bank.seen.length).toBe(before);
  expect(connection.session()).toBe(held);
});

test.each([
  ['two listed accounts', [giro, fakeExtraAccounts.listed]],
  ['no accounts', []],
  ['ten accounts', numbered(10)],
] as const)('accepts a login profile with %s', async (_name, accounts) => {
  const connection = createIngConnection({ ...login, accounts: [...accounts] }, fakeIngBank('several-accounts').exchange, fakeNow);
  expect((await connection.listAccounts()).kind).toBe('listed');
});

const throwingPin = {
  ...login,
  accounts: [giro],
  get pin(): string {
    throw new Error(privateCanary);
  },
};

test.each([
  [
    'an IBAN with wrong check digits in a later entry',
    { ...login, accounts: [giro, { ...fakeExtraAccounts.listed, iban: 'DE00500105170000000043' }] },
  ],
  ['an ING-shaped IBAN with wrong check digits', { ...login, accounts: [{ ...giro, iban: 'DE57500105170000000043' }] }],
  ['an IBAN of another bank', { ...login, accounts: [{ ...giro, iban: 'DE89370400440532013000' }] }],
  ['a key over 256 characters', { ...login, accounts: [giro, { ...fakeExtraAccounts.listed, accountKey: 'k'.repeat(257) }] }],
  ['a blank key', { ...login, accounts: [{ ...giro, accountKey: '   ' }] }],
  ['a repeated key', { ...login, accounts: [giro, { ...fakeExtraAccounts.listed, accountKey: giro.accountKey }] }],
  ['a repeated IBAN', { ...login, accounts: [giro, { ...fakeExtraAccounts.listed, iban: giro.iban }] }],
  ['eleven accounts', { ...login, accounts: numbered(11) }],
  ['a product ID with a space', { ...login, accounts: [giro], productId: 'SYNTHETIC PRODUCT' }],
  ['a product ID with a punctuation mark', { ...login, accounts: [giro], productId: 'bad!' }],
  ['an empty user', { ...login, accounts: [giro], userId: '' }],
  ['an empty PIN', { ...login, accounts: [giro], pin: '' }],
  ['a blank PIN', { ...login, accounts: [giro], pin: '   ' }],
  ['a PIN with a control character', { ...login, accounts: [giro], pin: 'pin\n' }],
  ['a PIN getter that throws', throwingPin],
] as const)('refuses a login profile with %s without a request', async (_name, profile) => {
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection(profile as IngLoginProfile, bank.exchange, fakeNow);
  expectSafeDiagnostic(await connection.readAccount(giro.accountKey, fakeWindow)).toEqual(invalidProfile);
  expectSafeDiagnostic(await connection.listAccounts()).toEqual(invalidProfile);
  expect(bank.seen).toEqual([]);
  expect(connection.session()).toBeUndefined();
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
  if (read) expectSafeDiagnostic(await read(fakeWindow)).toEqual(invalidProfile);
  expect(bank.seen).toEqual([]);
});

test('an account failure does not end the connection for the next account', async () => {
  const bank = fakeIngBank('several-accounts');
  const profile = { ...severalProfile, accounts: [fakeExtraAccounts.depot, giro] };
  const connection = createIngConnection(profile, bank.exchange, fakeNow);
  expectSafeDiagnostic(
    await connection.readAccount(fakeExtraAccounts.depot.accountKey, windowFor(fakeExtraAccounts.depot.accountKey)),
  ).toEqual({
    kind: 'failed',
    authRejected: false,
    reason: 'accountNotFound',
  });
  expect((await connection.readAccount(giro.accountKey, fakeWindow)).kind).toBe('complete');
  expect(bank.seen.filter((request) => request === 'HKSYN')).toEqual(['HKSYN']);
});

type Fault = (wire: string) => boolean;
const ordersFor = (number: string) => (wire: string) => wire.includes(`${number}::280:`);
const statementPage = (wire: string) => wire.includes("'HKKAZ:");
const continuation = (wire: string) => statementPage(wire) && wire.includes('PAGE');

function faultyBank(fault: Fault) {
  const bank = fakeIngBank('several-accounts');
  const exchange: FinTSTransport = async (url, wire) => {
    if (fault(wire)) throw new Error(privateCanary);
    return bank.exchange(url, wire);
  };
  return { bank, exchange };
}

test.each([
  [
    'the first statement page',
    { kind: 'incomplete', reason: 'transportFailed' },
    (wire: string) => statementPage(wire) && !continuation(wire),
  ],
  ['the page after a continuation mark', { kind: 'incomplete', reason: 'transportFailed' }, continuation],
  ['the balance order', { kind: 'failed', authRejected: false, reason: 'transportFailed' }, (wire: string) => wire.includes("'HKSAL:")],
] as const)('a giro fault on %s leaves the next accounts with fresh read state', async (_name, failure, step) => {
  const giroOrder = ordersFor('0000000042');
  const { bank, exchange } = faultyBank((wire) => giroOrder(wire) && step(wire));
  const connection = createIngConnection(severalProfile, exchange, fakeNow);
  const [giroResult, ...others] = await readAll(connection);
  expectSafeDiagnostic(giroResult ?? { kind: 'complete' }).toEqual(failure);
  expect(others.map(amountsOf)).toEqual([
    [-500n, -500n, 4300n],
    [-750n, -750n, 4400n],
  ]);
  const later = dialogsOf(bank.seen).slice(-4);
  expect(later).toEqual([
    ['HKIDN', 'HKKAZ', 'HKKAZ:next', 'HKEND'],
    ['HKIDN', 'HKSAL', 'HKEND'],
    ['HKIDN', 'HKKAZ', 'HKKAZ:next', 'HKEND'],
    ['HKIDN', 'HKSAL', 'HKEND'],
  ]);
  expect(bank.seen.filter((request) => request === 'HKSYN')).toEqual(['HKSYN']);
});

test('does not use a URL advertised in bank parameters for later requests', async () => {
  const bank = fakeIngBank('redirect-bpd');
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(result.kind).toBe('complete');
  expect(bank.seen).toContain('HKSAL');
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
