import { expect, test } from 'bun:test';
import {
  fakeDepot,
  fakeExtraAccounts,
  fakeIng,
  fakeIngBank,
  fakeNow,
  fakeWindow,
  privateCanary,
} from '../../src/banking/fints/fake-ing-bank';
import type { AccountLabels } from '../../src/banking/fints/ing-account-labels';
import { createIngConnection, type IngLoginProfile } from '../../src/banking/fints/ing-connection';
import type { ListedEntry } from '../../src/banking/listed-entry';
import { editedBank } from '../fixtures/ing-wire';
import { dialogsOf } from '../fixtures/sync-dialog';

const giro = { accountKey: fakeIng.accountKey, iban: fakeIng.iban };
const login = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin };
const configuredProfile: IngLoginProfile = {
  ...login,
  accounts: [giro, fakeExtraAccounts.listed, fakeExtraAccounts.discovered, fakeExtraAccounts.depot],
};
const privateValues = [
  privateCanary,
  fakeIng.pin,
  fakeIng.userId,
  fakeIng.productId,
  fakeIng.iban,
  fakeExtraAccounts.listed.iban,
  fakeExtraAccounts.discovered.iban,
  fakeExtraAccounts.depot.iban,
  'DE43500105170000000041',
  '0000000041',
  '0000000042',
  '0000000043',
  '0000000044',
  '0000000045',
  'INGFAKE',
  'FAKE-ING-SYSTEM',
];

const entry = (position: number, labels: Partial<AccountLabels>): AccountLabels => ({
  position,
  type: 'CheckingAccount',
  currency: 'EUR',
  iban: 'listed',
  statements: true,
  balance: true,
  depot: false,
  supported: true,
  configured: undefined,
  ...labels,
});

const labelsOf = (entries: readonly ListedEntry<AccountLabels>[]) => entries.map((listed) => listed.labels);

const expectedLabels = (configured: (key: string) => string | undefined) => [
  entry(1, {}),
  entry(2, { configured: configured(giro.accountKey) }),
  entry(3, { type: 'SavingsAccount', configured: configured(fakeExtraAccounts.listed.accountKey) }),
  entry(4, { type: 'SavingsAccount', iban: 'sepa', configured: configured(fakeExtraAccounts.discovered.accountKey) }),
  entry(5, { type: 'SecuritiesAccount', iban: 'absent', statements: false, balance: false, depot: true, supported: false }),
];

test.each(['mt940', 'camt'] as const)('%s: lists every UPD entry in order with labels only', async (format) => {
  const bank = fakeIngBank('several-accounts', format);
  const connection = createIngConnection(configuredProfile, bank.exchange, fakeNow);
  const result = await connection.listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(labelsOf(result.accounts)).toEqual(expectedLabels((key) => key));
  expect(result.session).toBe(connection.session() ?? '');
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKSPA', 'HKEND'],
  ]);
  const text = JSON.stringify(labelsOf(result.accounts));
  for (const value of privateValues) expect(text).not.toContain(value);
});

test.each([
  ['the saved form', fakeDepot.depotNumber],
  ['without leading zeros', '45'],
])('marks a configured depot by its number in %s', async (_form, depotNumber) => {
  const bank = fakeIngBank('several-accounts');
  const profile = { ...login, accounts: [giro], depots: [{ depotKey: fakeDepot.depotKey, depotNumber }] };
  const result = await createIngConnection(profile, bank.exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts[4]?.labels).toEqual(entry(5, { ...expectedLabels(() => undefined)[4], configured: fakeDepot.depotKey }));
  expect(result.accounts.filter((listed) => listed.labels.configured === fakeDepot.depotKey)).toHaveLength(1);
});

test('an account configured by IBAN keeps its name when a depot is configured with its number', async () => {
  const bank = fakeIngBank('several-accounts');
  const profile = { ...login, accounts: [giro], depots: [{ depotKey: fakeDepot.depotKey, depotNumber: '42' }] };
  const result = await createIngConnection(profile, bank.exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts.map((listed) => listed.labels.configured)).toEqual([undefined, giro.accountKey, undefined, undefined, undefined]);
});

test('does not mark a depot whose number differs from the configured one', async () => {
  const bank = fakeIngBank('several-accounts');
  const profile = { ...login, accounts: [giro], depots: [{ depotKey: fakeDepot.depotKey, depotNumber: '0000000046' }] };
  const result = await createIngConnection(profile, bank.exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts.map((listed) => listed.labels.configured)).toEqual([undefined, giro.accountKey, undefined, undefined, undefined]);
});

test('lists without configured accounts and marks none as configured', async () => {
  const bank = fakeIngBank('several-accounts');
  const result = await createIngConnection({ ...login, accounts: [], depots: [] }, bank.exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(labelsOf(result.accounts)).toEqual(expectedLabels(() => undefined));
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKSPA', 'HKEND'],
  ]);
});

test('lists after a read over the same login without another discovery', async () => {
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection({ ...login, accounts: [giro] }, bank.exchange, fakeNow);
  expect((await connection.readAccount(giro.accountKey, fakeWindow)).kind).toBe('complete');
  const result = await connection.listAccounts(connection.session());
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(labelsOf(result.accounts)).toEqual(expectedLabels((key) => (key === giro.accountKey ? key : undefined)));
  expect(bank.seen.filter((request) => request === 'HKSYN')).toEqual(['HKSYN']);
  expect(bank.seen.filter((request) => request === 'HKSPA')).toEqual(['HKSPA']);
});

test('lists with a saved session without synchronization', async () => {
  const first = createIngConnection(configuredProfile, fakeIngBank('several-accounts').exchange, fakeNow);
  const listed = await first.listAccounts();
  expect(listed.kind).toBe('listed');
  const bank = fakeIngBank('several-accounts');
  const result = await createIngConnection(configuredProfile, bank.exchange, fakeNow).listAccounts(first.session());
  expect(result).toMatchObject({ kind: 'listed', session: first.session() });
  if (result.kind !== 'listed') return;
  expect(labelsOf(result.accounts)).toEqual(expectedLabels((key) => key));
  expect(bank.seen).not.toContain('HKSYN');
});

test('lists without SEPA discovery when the bank requires a TAN for it', async () => {
  const { bank, exchange } = editedBank('several-accounts', (reply) => reply.replaceAll(':HKSPA:N', ':HKSPA:J'));
  const result = await createIngConnection(configuredProfile, exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts[3]?.labels).toMatchObject({ position: 4, iban: 'absent', supported: false, configured: undefined });
  expect(result.accounts[3]).toMatchObject({ entryKind: 'account', iban: null, bankKind: 'savings', supported: false });
  expect(bank.seen).not.toContain('HKSPA');
});

test.each([
  ['the bank parameters do not advertise HKSPA', 'several-accounts', (reply: string) => reply.replaceAll(':HKSPA:N', '')],
  ['every entry carries an IBAN', 'initial', (reply: string) => reply],
] as const)('lists without SEPA discovery when %s', async (_name, scenario, edit) => {
  const { bank, exchange } = editedBank(scenario, edit);
  const result = await createIngConnection({ ...login, accounts: [], depots: [] }, exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  expect(dialogsOf(bank.seen)).toEqual([['HKSYN', 'HKEND']]);
});

test('a refused login lists nothing', async () => {
  const bank = fakeIngBank('init-rejected');
  const connection = createIngConnection(configuredProfile, bank.exchange, fakeNow);
  expect(await connection.listAccounts()).toEqual({ kind: 'failed', authRejected: true, reason: 'initializationRefused' });
  expect(connection.session()).toBeUndefined();
});

test('lists an entry as unsupported when its IBAN does not end in its account number, as the read refuses it', async () => {
  const edit = (reply: string) => reply.replaceAll(':6+0000000043::280:', ':6+0000000046::280:');
  const key = fakeExtraAccounts.listed.accountKey;
  const reader = editedBank('several-accounts', edit);
  const read = await createIngConnection(configuredProfile, reader.exchange, fakeNow).readAccount(key, { ...fakeWindow, accountKey: key });
  expect(read).toEqual({ kind: 'failed', authRejected: false, reason: 'accountNotFound' });
  expect(reader.bank.seen).not.toContain('HKKAZ');
  const result = await createIngConnection(configuredProfile, editedBank('several-accounts', edit).exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts[2]?.labels).toEqual(entry(3, { type: 'SavingsAccount', supported: false, configured: key }));
  expect(result.accounts[2]).toMatchObject({ iban: fakeExtraAccounts.listed.iban, supported: false });
});

test('lists an entry as unsupported when SEPA discovery contradicts it, as the read refuses it', async () => {
  const edit = (reply: string) =>
    reply.replace(
      `J:${fakeExtraAccounts.listed.iban}:INGDDEFFXXX:0000000043::280:`,
      `N:${fakeExtraAccounts.listed.iban}:INGDDEFFXXX:0000000043::280:`,
    );
  const key = fakeExtraAccounts.listed.accountKey;
  const read = await createIngConnection(configuredProfile, editedBank('several-accounts', edit).exchange, fakeNow).readAccount(key, {
    ...fakeWindow,
    accountKey: key,
  });
  expect(read).toEqual({ kind: 'failed', authRejected: false, reason: 'accountNotFound' });
  const result = await createIngConnection(configuredProfile, editedBank('several-accounts', edit).exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts[2]?.labels).toMatchObject({ position: 3, supported: false, configured: key });
  expect(result.accounts[2]).toMatchObject({ iban: fakeExtraAccounts.listed.iban, supported: false });
  expect(result.accounts[1]?.labels).toMatchObject({ position: 2, supported: true });
  expect(result.accounts[1]).toMatchObject({ iban: fakeIng.iban, supported: true });
});

const account = (iban: string, bankKind: ListedEntry<AccountLabels>['bankKind']): Omit<ListedEntry<AccountLabels>, 'labels'> => ({
  entryKind: 'account',
  iban,
  depotNumber: null,
  currency: 'EUR',
  bankKind,
  supported: true,
});

const identities = (entries: readonly ListedEntry<AccountLabels>[]) => entries.map(({ labels: _labels, ...identity }) => identity);

test.each(['mt940', 'camt'] as const)(
  '%s: lists the identity of every entry and the depot as unsupported without the depot order in the bank parameters',
  async (format) => {
    const bank = fakeIngBank('several-accounts', format);
    const result = await createIngConnection({ ...login, accounts: [], depots: [] }, bank.exchange, fakeNow).listAccounts();
    expect(result.kind).toBe('listed');
    if (result.kind !== 'listed') return;
    expect(identities(result.accounts)).toEqual([
      account('DE43500105170000000041', 'checking'),
      account(fakeIng.iban, 'checking'),
      account(fakeExtraAccounts.listed.iban, 'savings'),
      account(fakeExtraAccounts.discovered.iban, 'savings'),
      { entryKind: 'depot', iban: null, depotNumber: fakeDepot.depotNumber, currency: 'EUR', bankKind: 'depot', supported: false },
    ]);
    expect(result.accounts.every((listed) => listed.labels.configured === undefined)).toBe(true);
    expect(dialogsOf(bank.seen)).toEqual([
      ['HKSYN', 'HKEND'],
      ['HKIDN', 'HKSPA', 'HKEND'],
    ]);
    const text = JSON.stringify(result.accounts);
    for (const value of [privateCanary, fakeIng.pin, fakeIng.userId, fakeIng.productId, 'Other fixture', 'INGFAKE', 'FAKE-ING-SYSTEM']) {
      expect(text).not.toContain(value);
    }
  },
);

test('pairs every listed identity with the labels of the same entry', async () => {
  const depots = [{ depotKey: fakeDepot.depotKey, depotNumber: fakeDepot.depotNumber }];
  const keyOf = new Map(configuredProfile.accounts.map((configured) => [configured.iban, configured.accountKey]));
  const bank = fakeIngBank('several-accounts');
  const result = await createIngConnection({ ...configuredProfile, depots }, bank.exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  const expected = result.accounts.map((listed, index) => ({
    position: index + 1,
    configured: listed.iban === null ? fakeDepot.depotKey : keyOf.get(listed.iban),
    depot: listed.entryKind === 'depot',
  }));
  expect(result.accounts.map(({ labels }) => ({ position: labels.position, configured: labels.configured, depot: labels.depot }))).toEqual(
    expected,
  );
  expect(expected.map((pairing) => pairing.configured)).toEqual([
    undefined,
    giro.accountKey,
    fakeExtraAccounts.listed.accountKey,
    fakeExtraAccounts.discovered.accountKey,
    fakeDepot.depotKey,
  ]);
});

test.each([
  ['the bank parameters lack the balance order', (reply: string) => reply.replace("HISALS:6:6+1+1+0'", ''), 'failed'],
  ['the statement order needs a TAN', (reply: string) => reply.replaceAll(':HKKAZ:N:', ':HKKAZ:J:'), 'actionRequired'],
  [
    'the statement order gives no valid day limit',
    (reply: string) => reply.replace('HIKAZS:7:6+1+1+0+90:N:N', 'HIKAZS:7:6+1+1+0+0:N:N'),
    'failed',
  ],
] as const)('lists every account as unsupported when %s, as the read stops before sending', async (_case, edit, readKind) => {
  const listing = editedBank('several-accounts', edit);
  const result = await createIngConnection({ ...login, accounts: [], depots: [] }, listing.exchange, fakeNow).listAccounts();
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
  const reading = editedBank('several-accounts', edit);
  const readProfile = { ...login, accounts: [giro, fakeExtraAccounts.listed, fakeExtraAccounts.discovered] };
  const read = await createIngConnection(readProfile, reading.exchange, fakeNow).readAccount(giro.accountKey, fakeWindow);
  expect(read.kind).toBe(readKind);
  expect(reading.bank.seen).not.toContain('HKKAZ');
  expect(reading.bank.seen).not.toContain('HKSAL');
});
