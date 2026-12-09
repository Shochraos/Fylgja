import { expect, test } from 'bun:test';
import type { BankAccount } from 'lib-fints';
import { FinTSClient, FinTSConfig } from 'lib-fints';
import { fakeDepot, fakeIng, fakeIngBank, otherBankCode } from '../../src/banking/fints/fake-ing-bank';
import { ingBankCode } from '../../src/banking/fints/ing-account-match';
import { identifiedDepot, namesDepot, selectDepot } from '../../src/banking/fints/ing-depot-match';
import { ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import { untracked } from '../../src/banking/fints/library-calls';

async function depotConfig() {
  const config = FinTSConfig.forFirstTimeUse(fakeIng.productId, '1', ingFinTsUrl, ingBankCode, fakeIng.userId, fakeIng.pin);
  await new FinTSClient(config, fakeIngBank('depot').exchange).synchronize();
  const entries = config.bankingInformation.upd?.bankAccounts ?? [];
  const depot = entries.find((entry) => entry.accountNumber === fakeDepot.depotNumber);
  if (!depot) throw new Error('fixture depot entry missing');
  return { config, entries, depot };
}

async function selectWith(
  change: (depot: BankAccount) => BankAccount | readonly BankAccount[],
  depotNumber: string = fakeDepot.depotNumber,
) {
  const { config, entries, depot } = await depotConfig();
  const changed = change({ ...depot });
  const others = entries.filter((entry) => entry !== depot);
  const replaced = [...others, ...(Array.isArray(changed) ? changed : [changed])];
  const upd = config.bankingInformation.upd;
  if (!upd) throw new Error('fixture UPD missing');
  upd.bankAccounts = replaced;
  return selectDepot(replaced, depotNumber, config, untracked);
}

type Change = (depot: BankAccount) => BankAccount | readonly BankAccount[];
type Refusal = 'accountNotFound' | 'accountNotSupported' | 'replyMalformed';

function withoutTypeCode(entry: BankAccount, accountType: unknown): BankAccount {
  const { accountTypeCode: _code, ...rest } = entry as BankAccount & { accountTypeCode?: unknown };
  return { ...rest, accountType } as BankAccount;
}

test('selects the depot entry and keeps its account number', async () => {
  const { config, entries, depot } = await depotConfig();
  expect(depot).toMatchObject({ accountTypeCode: 30, currency: 'EUR' });
  const selection = selectDepot(entries, fakeDepot.depotNumber, config, untracked);
  expect(selection).toEqual({ kind: 'selected', entry: depot, depot: { accountNumber: fakeDepot.depotNumber } });
});

test('compares the depot number zero-padded', async () => {
  expect((await selectWith((depot) => depot, '45')).kind).toBe('selected');
});

const accepted: readonly (readonly [string, Change])[] = [
  ['Kontoart 39', (depot: BankAccount) => ({ ...depot, accountTypeCode: 39 })],
  ['an unstated Kontoart', (depot: BankAccount) => ({ ...depot, accountTypeCode: undefined })],
  ['a stale entry labelled as securities account', (depot: BankAccount) => withoutTypeCode(depot, 'SecuritiesAccount')],
  [
    'an absent currency',
    (depot: BankAccount) => {
      const { currency: _currency, ...rest } = depot;
      return rest as BankAccount;
    },
  ],
];

test.each(accepted)('accepts %s', async (_name, change) => {
  expect((await selectWith(change)).kind).toBe('selected');
});

const refusals: readonly (readonly [string, Change, Refusal])[] = [
  ['two entries with that number', (depot: BankAccount) => [depot, { ...depot }], 'accountNotFound'],
  ['a sub-account', (depot: BankAccount) => ({ ...depot, subAccountId: '1' }), 'accountNotFound'],
  ['another bank', (depot: BankAccount) => ({ ...depot, bank: { country: 280, bankId: otherBankCode } }), 'accountNotFound'],
  ['a sub-account that is not text', (depot: BankAccount) => ({ ...depot, subAccountId: 7 }) as unknown as BankAccount, 'replyMalformed'],
  ['no own HKWPD permission', (depot: BankAccount) => ({ ...depot, allowedTransactions: [] }), 'accountNotSupported'],
  ['Kontoart 1', (depot: BankAccount) => ({ ...depot, accountTypeCode: 1 }), 'accountNotSupported'],
  ['Kontoart 29', (depot: BankAccount) => ({ ...depot, accountTypeCode: 29 }), 'accountNotSupported'],
  ['Kontoart 40', (depot: BankAccount) => ({ ...depot, accountTypeCode: 40 }), 'accountNotSupported'],
  ['a stale entry labelled as checking account', (depot: BankAccount) => withoutTypeCode(depot, 'CheckingAccount'), 'accountNotSupported'],
  ['another currency', (depot: BankAccount) => ({ ...depot, currency: 'USD' }), 'accountNotSupported'],
];

test.each(refusals)('refuses %s', async (_name, change, reason) => {
  expect(await selectWith(change)).toEqual({ kind: 'refused', reason });
});

test('refuses a depot number the UPD does not list', async () => {
  expect(await selectWith((depot) => depot, '46')).toEqual({ kind: 'refused', reason: 'accountNotFound' });
});

const changedEntries = async (change: Change) => {
  const { entries, depot } = await depotConfig();
  const changed = change({ ...depot });
  return [...entries.filter((entry) => entry !== depot), ...(Array.isArray(changed) ? changed : [changed])];
};

test.each([...accepted.map(([name, change]) => [name, change, 'selected'] as const), ...refusals])(
  'the listing identifies the depot exactly when the read finds it: %s',
  async (_name, change, outcome) => {
    const entries = await changedEntries(change);
    const { config } = await depotConfig();
    const identified = identifiedDepot(entries, fakeDepot.depotNumber);
    const selection = selectDepot(entries, fakeDepot.depotNumber, config, untracked);
    const found = outcome !== 'accountNotFound' && outcome !== 'replyMalformed';
    expect(identified !== undefined).toBe(found);
    if (selection.kind === 'selected') expect(identified).toBe(selection.entry);
  },
);

test('names a depot only by its number at ING without a sub-account', async () => {
  const { depot } = await depotConfig();
  expect(namesDepot(depot, fakeDepot.depotNumber)).toBe(true);
  expect(namesDepot(depot, '45')).toBe(true);
  expect(namesDepot(depot, '46')).toBe(false);
  expect(namesDepot({ ...depot, subAccountId: '1' }, fakeDepot.depotNumber)).toBe(false);
  expect(namesDepot({ ...depot, bank: { country: 280, bankId: otherBankCode } }, fakeDepot.depotNumber)).toBe(false);
  expect(namesDepot({ ...depot, bank: { country: 276, bankId: ingBankCode } }, fakeDepot.depotNumber)).toBe(false);
  expect(namesDepot({ ...depot, accountNumber: 45 }, fakeDepot.depotNumber)).toBe(false);
  expect(namesDepot(undefined, fakeDepot.depotNumber)).toBe(false);
  expect(identifiedDepot(undefined, fakeDepot.depotNumber)).toBeUndefined();
});

test('refuses a UPD that is not a list', async () => {
  const { config } = await depotConfig();
  expect(selectDepot(undefined, fakeDepot.depotNumber, config, untracked)).toEqual({ kind: 'refused', reason: 'accountNotFound' });
});
