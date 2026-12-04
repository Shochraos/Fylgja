import { expect, test } from 'bun:test';
import type { BankAccount } from 'lib-fints';
import { FinTSClient, FinTSConfig } from 'lib-fints';
import { fakeDepot, fakeIng, fakeIngBank, otherBankCode } from '../src/banking/fints/fake-ing-bank';
import { ingBankCode } from '../src/banking/fints/ing-account-match';
import { selectDepot } from '../src/banking/fints/ing-depot-match';
import { ingFinTsUrl } from '../src/banking/fints/ing-transport';
import { untracked } from '../src/banking/fints/library-calls';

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

test('refuses a UPD that is not a list', async () => {
  const { config } = await depotConfig();
  expect(selectDepot(undefined, fakeDepot.depotNumber, config, untracked)).toEqual({ kind: 'refused', reason: 'accountNotFound' });
});
