import { expect, test } from 'bun:test';
import { cashBalanceQuery, historyQuery, overviewQuery, overviewResponse } from '../src/http/net-worth-schemas';

const id = '3cf31ff2-d273-4a79-9035-121108be7691';

test('the bucket flags default to true and take the first of repeated values', () => {
  expect(overviewQuery.parse({})).toEqual({ investments: true, liabilities: true });
  expect(overviewQuery.parse({ investments: 'false', liabilities: 'true' })).toEqual({ investments: false, liabilities: true });
  expect(overviewQuery.parse({ investments: ['false', 'true'] })).toEqual({ investments: false, liabilities: true });
  expect(overviewQuery.safeParse({ investments: 'yes' }).success).toBe(false);
  expect(overviewQuery.safeParse({ liabilities: 'TRUE' }).success).toBe(false);
});

test('months is a whole number from 1 to 36 and defaults to 12', () => {
  expect(historyQuery.parse({})).toEqual({ months: 12, investments: true, liabilities: true });
  expect([historyQuery.parse({ months: '1' }).months, historyQuery.parse({ months: '36' }).months]).toEqual([1, 36]);
  for (const months of ['0', '37', '01', '1.5', '-1', ''])
    expect(`${months} ${historyQuery.safeParse({ months }).success}`).toBe(`${months} false`);
});

test('month is an optional calendar month', () => {
  expect(cashBalanceQuery.parse({})).toEqual({});
  expect(cashBalanceQuery.parse({ month: '2026-02' })).toEqual({ month: '2026-02' });
  for (const month of ['2026-13', '2026-2', '1999-12', '2026-02-01'])
    expect(`${month} ${cashBalanceQuery.safeParse({ month }).success}`).toBe(`${month} false`);
});

test('accounts takes 1 to 20 comma-separated GUIDs in lower case', () => {
  expect(cashBalanceQuery.parse({ accounts: `${id},${id.toUpperCase()}` })).toEqual({ accounts: [id, id] });
  expect(cashBalanceQuery.parse({ accounts: Array(20).fill(id).join(',') }).accounts).toHaveLength(20);
  for (const accounts of ['', `${id},`, 'not-a-guid', Array(21).fill(id).join(',')])
    expect(cashBalanceQuery.safeParse({ accounts }).success).toBe(false);
});

const manualItem = {
  kind: 'manual',
  id,
  displayName: 'Wallet',
  accountKind: 'cash',
  currency: 'EUR',
  role: 'owner',
  counted: true,
  balance: { amountMinor: '-5', currency: 'EUR', day: '2026-01-31' },
  paidIn: null,
  gain: null,
  monthChange: { amountMinor: '0', currency: 'EUR' },
};

const emptyOverview = { banks: [], shared: [], netWorth: { totals: [], missing: [], changeMissing: [] } };

test('the overview response takes manual groups with or without a bank and manual items only there', () => {
  const group = { bank: null, lastEntryDay: '2026-01-31', subtotals: [{ amountMinor: '-5', currency: 'EUR' }], items: [manualItem] };
  const banked = { ...group, bank: { id, name: 'Bank' } };
  expect(overviewResponse.safeParse({ ...emptyOverview, manual: [banked, group] }).success).toBe(true);
  expect(overviewResponse.safeParse({ ...emptyOverview, manual: [{ ...group, lastEntryDay: null, items: [] }] }).success).toBe(true);
  expect(overviewResponse.safeParse(emptyOverview).success).toBe(false);
  expect(
    overviewResponse.safeParse({ ...emptyOverview, manual: [{ ...group, items: [{ ...manualItem, accountKind: 'loan' }] }] }).success,
  ).toBe(false);
  expect(overviewResponse.safeParse({ ...emptyOverview, shared: [{ bankCode: '1', items: [manualItem] }], manual: [] }).success).toBe(
    false,
  );
});
