import { expect, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import { accountDay } from '../../src/banking/fints/checks';
import {
  fakeDepot,
  fakeExtraAccounts,
  fakeIng,
  fakeIngBank,
  fakeNow,
  fakeWindow,
  privateCanary,
} from '../../src/banking/fints/fake-ing-bank';
import { createIngConnection, type IngLoginProfile } from '../../src/banking/fints/ing-connection';
import type { ReadResult } from '../../src/banking/fints/types';
import { syncWindow } from '../../src/banking/sync-window';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import { dialogsOf } from '../fixtures/sync-dialog';

const giro = { accountKey: fakeIng.accountKey, iban: fakeIng.iban };
const severalProfile: IngLoginProfile = {
  productId: fakeIng.productId,
  userId: fakeIng.userId,
  pin: fakeIng.pin,
  accounts: [giro, fakeExtraAccounts.listed, fakeExtraAccounts.discovered],
};
const keys = severalProfile.accounts.map((account) => account.accountKey);
const windowFor = (accountKey: string) => ({ ...fakeWindow, accountKey });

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

test.each(['mt940', 'camt'] as const)('%s: reads three accounts over one login with one SEPA discovery', async (format) => {
  const bank = fakeIngBank('several-accounts', format);
  const connection = createIngConnection(severalProfile, bank.exchange, fakeNow);
  expect(connection.session()).toBeUndefined();
  const results = await readAll(connection);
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
  for (const privateValue of [fakeIng.pin, fakeIng.userId, fakeIng.iban, fakeExtraAccounts.discovered.iban, privateCanary]) {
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

test('refuses an account key outside the profile without a request', async () => {
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection(severalProfile, bank.exchange, fakeNow);
  const result = await connection.readAccount('unconfigured-fixture', windowFor('unconfigured-fixture'));
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidWindow' });
  expect(bank.seen).toEqual([]);
  expect(connection.session()).toBeUndefined();
});

test('refuses a window for another configured account', async () => {
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection(severalProfile, bank.exchange, fakeNow);
  const result = await connection.readAccount(giro.accountKey, windowFor(fakeExtraAccounts.listed.accountKey));
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidWindow' });
  expect(bank.seen).toEqual([]);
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
    expectSafeDiagnostic(await connection.readAccount(key, windowFor(key), session)).toEqual({
      kind: 'failed',
      authRejected: false,
      reason: 'invalidSession',
    });
    expectSafeDiagnostic(await connection.listAccounts(session)).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidSession' });
  }
  expect(bank.seen.length).toBe(before);
  expect(connection.session()).toBe(held);
});

test('refuses a session from another product before any request', async () => {
  const source = createIngConnection(severalProfile, fakeIngBank('several-accounts').exchange, fakeNow);
  await source.readAccount(giro.accountKey, fakeWindow);
  const bank = fakeIngBank('several-accounts');
  const other = createIngConnection({ ...severalProfile, productId: 'OTHER-SYNTHETIC-PRODUCT' }, bank.exchange, fakeNow);
  expectSafeDiagnostic(await other.readAccount(giro.accountKey, fakeWindow, source.session())).toEqual({
    kind: 'failed',
    authRejected: false,
    reason: 'invalidSession',
  });
  expect(bank.seen).toEqual([]);
});

test.each([
  ['rejected', { kind: 'failed', authRejected: true, reason: 'loginRejected' }, 'HKKAZ:next'],
  ['init-rejected', { kind: 'failed', authRejected: true, reason: 'initializationRefused' }, 'HKSYN'],
] as const)('after %s on the first account, later accounts get the same refusal and no request', async (scenario, refused, last) => {
  let initializations = 0;
  const bank = fakeIngBank(scenario);
  const exchange: FinTSTransport = async (url, wire) => {
    if (wire.includes("'HKIDN:")) initializations++;
    return bank.exchange(url, wire);
  };
  const connection = createIngConnection(severalProfile, exchange, fakeNow);
  const first = await connection.readAccount(giro.accountKey, fakeWindow);
  expect(first).toEqual(refused);
  expect(Object.isFrozen(first)).toBe(true);
  const requests = bank.seen.length;
  const sent = initializations;
  const later = [
    await connection.readAccount(fakeExtraAccounts.listed.accountKey, windowFor(fakeExtraAccounts.listed.accountKey)),
    await connection.readAccount(fakeExtraAccounts.discovered.accountKey, windowFor(fakeExtraAccounts.discovered.accountKey)),
    await connection.listAccounts(),
  ];
  expect(later).toEqual([refused, refused, refused]);
  expect(bank.seen.length).toBe(requests);
  expect(initializations).toBe(sent);
  expect(bank.seen.at(-1)).toBe(last);
  expect(bank.seen.filter((request) => request === 'HKSYN')).toEqual(['HKSYN']);
});

test.each([
  ['a version 1 token', (systemId: string, binding: string) => JSON.stringify([1, systemId, binding])],
  ['a version 3 token', (systemId: string, binding: string) => JSON.stringify([3, systemId, binding])],
] as const)('refuses %s before any request', async (_name, token) => {
  const source = createIngConnection(severalProfile, fakeIngBank('several-accounts').exchange, fakeNow);
  await source.readAccount(giro.accountKey, fakeWindow);
  const session = source.session();
  expect(session).toBeDefined();
  const [, systemId, binding] = JSON.parse(session ?? '[]');
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection(severalProfile, bank.exchange, fakeNow);
  expectSafeDiagnostic(await connection.readAccount(giro.accountKey, fakeWindow, token(systemId, binding))).toEqual({
    kind: 'failed',
    authRejected: false,
    reason: 'invalidSession',
  });
  expect(bank.seen).toEqual([]);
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

test('refuses an invalid login profile without a request', async () => {
  const bank = fakeIngBank('several-accounts');
  for (const profile of [
    { ...severalProfile, accounts: [giro, giro] },
    { ...severalProfile, accounts: [giro, { ...fakeExtraAccounts.listed, iban: giro.iban }] },
    { ...severalProfile, accounts: Array.from({ length: 11 }, (_, index) => ({ accountKey: `fixture-${index}`, iban: giro.iban })) },
    { ...severalProfile, pin: '' },
  ]) {
    const connection = createIngConnection(profile, bank.exchange, fakeNow);
    expectSafeDiagnostic(await connection.readAccount(giro.accountKey, fakeWindow)).toEqual({
      kind: 'failed',
      authRejected: false,
      reason: 'invalidProfile',
    });
    expectSafeDiagnostic(await connection.listAccounts()).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidProfile' });
  }
  expect(bank.seen).toEqual([]);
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

test('checks a balance reply against the account being read, not the giro', async () => {
  const bank = fakeIngBank('several-accounts');
  const exchange: FinTSTransport = async (url, wire) => {
    const reply = await bank.exchange(url, wire);
    if (!wire.includes("'HKSAL:") || !wire.includes('0000000043::280:')) return reply;
    return reply.replace(/HISAL:4:6:(\d+)\+0000000043::280:/, 'HISAL:4:6:$1+0000000042::280:');
  };
  const connection = createIngConnection(severalProfile, exchange, fakeNow);
  const [giroResult, savings, discovered] = await readAll(connection);
  expect(amountsOf(giroResult ?? { kind: 'failed', authRejected: false, reason: 'unexpectedError' })).toEqual([-1234n, -1234n, 8000n]);
  expectSafeDiagnostic(savings ?? { kind: 'complete' }).toEqual({ kind: 'failed', authRejected: false, reason: 'balanceInvalid' });
  expect(amountsOf(discovered ?? { kind: 'failed', authRejected: false, reason: 'unexpectedError' })).toEqual([-750n, -750n, 4400n]);
});

const emptyProfile: IngLoginProfile = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin, accounts: [], depots: [] };
const giroEntry = { entryKind: 'account', iban: fakeIng.iban, depotNumber: null, currency: 'EUR', bankKind: 'checking', supported: true };
const otherEntry = { ...giroEntry, iban: 'DE43500105170000000041' };

test('the depot scenario lists the depot by its number as supported', async () => {
  const bank = fakeIngBank('depot');
  const connection = createIngConnection(emptyProfile, bank.exchange, fakeNow);
  const result = await connection.listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts).toMatchObject([
    otherEntry,
    giroEntry,
    { entryKind: 'depot', iban: null, depotNumber: fakeDepot.depotNumber, currency: 'EUR', bankKind: 'depot', supported: true },
  ]);
  expect(result.accounts.map((listed) => listed.labels.configured)).toEqual([undefined, undefined, undefined]);
  expect(result.accounts[2]?.labels).toMatchObject({ depot: true, supported: false });
  expect(JSON.stringify(result.accounts)).not.toContain(privateCanary);
  expect(bank.seen).not.toContain('HKWPD');
});

test('a depot entry without the depot order is an unsupported account without IBAN', async () => {
  const result = await createIngConnection(emptyProfile, fakeIngBank('depot-unsupported').exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts[2]).toMatchObject({
    entryKind: 'account',
    iban: null,
    depotNumber: null,
    currency: 'EUR',
    bankKind: 'depot',
    supported: false,
  });
});

test.each(['depot-tan', 'depot-no-order'] as const)(
  '%s: lists the depot as unsupported because its read would not be sent',
  async (scenario) => {
    const bank = fakeIngBank(scenario);
    const result = await createIngConnection(emptyProfile, bank.exchange, fakeNow).listAccounts();
    expect(result.kind).toBe('listed');
    if (result.kind !== 'listed') return;
    expect(result.accounts[2]).toMatchObject({
      entryKind: 'depot',
      depotNumber: fakeDepot.depotNumber,
      bankKind: 'depot',
      supported: false,
    });
    expect(bank.seen).not.toContain('HKWPD');
  },
);

const editedBank = (edit: (reply: string) => string) => {
  const bank = fakeIngBank('several-accounts');
  const exchange: FinTSTransport = async (url, wire) => {
    const reply = edit(await bank.exchange(url, wire));
    return reply.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(reply.length).padStart(12, '0')}`);
  };
  return { bank, exchange };
};

test.each([
  ['the bank parameters lack the balance order', (reply: string) => reply.replace("HISALS:6:6+1+1+0'", ''), 'failed'],
  ['the statement order needs a TAN', (reply: string) => reply.replaceAll(':HKKAZ:N:', ':HKKAZ:J:'), 'actionRequired'],
  [
    'the statement order gives no valid day limit',
    (reply: string) => reply.replace('HIKAZS:7:6+1+1+0+90:N:N', 'HIKAZS:7:6+1+1+0+0:N:N'),
    'failed',
  ],
] as const)('lists every account as unsupported when %s, as the read stops before sending', async (_case, edit, readKind) => {
  const listing = editedBank(edit);
  const result = await createIngConnection(emptyProfile, listing.exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts.map((listed) => listed.supported)).toEqual([false, false, false, false, false]);
  expect(result.accounts.map((listed) => listed.labels.supported)).toEqual([true, true, true, true, false]);
  expect(result.accounts.map((listed) => listed.iban)).toEqual([
    'DE43500105170000000041',
    fakeIng.iban,
    fakeExtraAccounts.listed.iban,
    fakeExtraAccounts.discovered.iban,
    null,
  ]);
  const reading = editedBank(edit);
  const read = await createIngConnection(severalProfile, reading.exchange, fakeNow).readAccount(
    giro.accountKey,
    windowFor(giro.accountKey),
  );
  expect(read.kind).toBe(readKind);
  expect(reading.bank.seen).not.toContain('HKKAZ');
  expect(reading.bank.seen).not.toContain('HKSAL');
});

test('refuses a window that ends before it starts, as after the clock went back, before contacting the bank', async () => {
  const today = accountDay(fakeNow());
  const window = syncWindow(today, today);
  const bank = fakeIngBank('initial');
  const result = await createIngConnection(severalProfile, bank.exchange, fakeNow).readAccount(giro.accountKey, {
    accountKey: giro.accountKey,
    ...window,
  });
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidWindow' });
  expect(bank.seen).toEqual([]);
});
