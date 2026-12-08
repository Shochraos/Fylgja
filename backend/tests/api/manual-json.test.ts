import { expect, test } from 'bun:test';
import { manualEntryJson, manualListingJson } from '../../src/http/manual-json';

test('an entry shows its amounts as decimal strings and a missing paid-in as null', () => {
  expect(manualEntryJson('securities', { day: '2026-12-04', amountMinor: -9007199254740993n, paidInMinor: null })).toEqual({
    day: '2026-12-04',
    amountMinor: '-9007199254740993',
    paidInMinor: null,
  });
  expect(manualEntryJson('securities', { day: '2026-12-04', amountMinor: 0n, paidInMinor: 10n ** 15n })).toEqual({
    day: '2026-12-04',
    amountMinor: '0',
    paidInMinor: '1000000000000000',
  });
});

test('an entry of an account that is not securities shows no paid-in', () => {
  expect(manualEntryJson('cash', { day: '2026-12-04', amountMinor: 5n, paidInMinor: 4n })).toEqual({
    day: '2026-12-04',
    amountMinor: '5',
    paidInMinor: null,
  });
});

test('the listing keeps the order and fields of banks and accounts', () => {
  const bank = { id: 'b', name: 'Bank' };
  const account = {
    id: 'a',
    role: 'owner',
    sharedBy: null,
    bankId: 'b',
    displayName: 'Depot',
    kind: 'securities',
    currency: 'EUR',
  } as const;
  expect(
    manualListingJson({
      banks: [bank],
      accounts: [
        { ...account, latest: { day: '2026-12-01', amountMinor: 5n, paidInMinor: 4n } },
        { ...account, id: 'c', bankId: null, latest: null },
        { ...account, id: 'v', role: 'viewer', sharedBy: { username: 'bob', displayName: 'Bob' }, bankId: null, latest: null },
      ],
    }),
  ).toEqual({
    banks: [bank],
    accounts: [
      { ...account, latest: { day: '2026-12-01', amountMinor: '5', paidInMinor: '4' } },
      { ...account, id: 'c', bankId: null, latest: null },
      { ...account, id: 'v', role: 'viewer', sharedBy: { username: 'bob', displayName: 'Bob' }, bankId: null, latest: null },
    ],
  });
});

test('the listing shows no paid-in for an account that is not securities', () => {
  const account = { id: 'a', role: 'owner', sharedBy: null, bankId: null, displayName: 'Wallet', kind: 'cash', currency: 'EUR' } as const;
  expect(
    manualListingJson({ banks: [], accounts: [{ ...account, latest: { day: '2026-12-01', amountMinor: 5n, paidInMinor: 4n } }] }),
  ).toEqual({ banks: [], accounts: [{ ...account, latest: { day: '2026-12-01', amountMinor: '5', paidInMinor: null } }] });
});
