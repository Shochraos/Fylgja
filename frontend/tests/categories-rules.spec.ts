import { expect, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { categorySwatch, lowestFreeSlot } from '../src/lib/category-colours';
import { transactionsPageQuery } from '../src/lib/category-reads';
import { coverage, monthCoverage, type OverviewAccount } from '../src/lib/spending-coverage';
import { coverageText, dayText, rangeText } from '../src/lib/spending-labels';
import { isReadableRange, overTimeMonths, type PeriodChoice, periodRange, recentMonths } from '../src/lib/spending-periods';
import { chooseCurrency, type ShapeOptions, type SpendingTotal, shapeSpending, spendingCurrencies } from '../src/lib/spending-shape';
import { type CategoriesResponse, fixtureCodeGroup } from './support/fixtures';

// The Categories page's rules without a page: periods, sync coverage, the
// shaping of spending totals into chart slices, colour slots, the table's
// query and the category reasons.

test.describe('periods', () => {
  const month = (value: string): PeriodChoice => ({ kind: 'month', month: value });

  test('every option on 18 Nov 2026', () => {
    const today = '2026-11-18';
    // The current month reads to its last day, labels to today and compares with the same days of October.
    expect(periodRange(month('2026-11'), today)).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      labelTo: '2026-11-18',
      comparison: { from: '2026-10-01', to: '2026-10-18' },
    });
    expect(periodRange(month('2026-10'), today)).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
      labelTo: '2026-10-31',
      comparison: { from: '2026-09-01', to: '2026-09-30' },
    });
    expect(periodRange({ kind: 'last3' }, today)).toEqual({
      from: '2026-09-01',
      to: '2026-11-30',
      labelTo: '2026-11-18',
      comparison: { from: '2026-06-01', to: '2026-08-18' },
    });
    expect(periodRange({ kind: 'year' }, today)).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
      labelTo: '2026-11-18',
      comparison: { from: '2025-01-01', to: '2025-11-18' },
    });
    // A custom range compares with the equally long range just before it.
    expect(periodRange({ kind: 'custom', from: '2026-11-05', to: '2026-11-18' }, today)).toEqual({
      from: '2026-11-05',
      to: '2026-11-18',
      labelTo: '2026-11-18',
      comparison: { from: '2026-10-22', to: '2026-11-04' },
    });
  });

  test('every option on 31 Mar 2026 clamps to the shorter month', () => {
    const today = '2026-03-31';
    expect(periodRange(month('2026-03'), today)).toEqual({
      from: '2026-03-01',
      to: '2026-03-31',
      labelTo: '2026-03-31',
      comparison: { from: '2026-02-01', to: '2026-02-28' },
    });
    expect(periodRange(month('2026-02'), today)).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
      labelTo: '2026-02-28',
      comparison: { from: '2026-01-01', to: '2026-01-31' },
    });
    expect(periodRange({ kind: 'last3' }, today)).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
      labelTo: '2026-03-31',
      comparison: { from: '2025-10-01', to: '2025-12-31' },
    });
    expect(periodRange({ kind: 'year' }, today)).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
      labelTo: '2026-03-31',
      comparison: { from: '2025-01-01', to: '2025-03-31' },
    });
    // Three months before 31 May is 31 Feb, clamped to 28 Feb.
    expect(periodRange({ kind: 'last3' }, '2026-05-31').comparison).toEqual({ from: '2025-12-01', to: '2026-02-28' });
  });

  test('this year on 29 Feb 2028 compares with 28 Feb 2027', () => {
    expect(periodRange({ kind: 'year' }, '2028-02-29')).toEqual({
      from: '2028-01-01',
      to: '2028-12-31',
      labelTo: '2028-02-29',
      comparison: { from: '2027-01-01', to: '2027-02-28' },
    });
  });

  test('a pending entry dated later this month lies inside the current month read', () => {
    const { from, to } = periodRange(month('2026-11'), '2026-11-18');
    const pendingDay = '2026-11-25';
    expect(pendingDay >= from && pendingDay <= to).toBe(true);
  });

  test('the month list, the over-time months and the readable range', () => {
    expect(recentMonths('2026-02-10', 4)).toEqual(['2026-02', '2026-01', '2025-12', '2025-11']);
    // One month: six months ending with it; two or more: the period's own months.
    expect(overTimeMonths({ from: '2026-11-01', to: '2026-11-30' })).toEqual({ from: '2026-06', to: '2026-11' });
    expect(overTimeMonths({ from: '2026-01-01', to: '2026-12-31' })).toEqual({ from: '2026-01', to: '2026-12' });
    expect(isReadableRange({ from: '2025-01-01', to: '2026-01-01' })).toBe(true);
    expect(isReadableRange({ from: '2025-01-01', to: '2026-01-02' })).toBe(false);
    expect(isReadableRange({ from: '2026-01-02', to: '2026-01-01' })).toBe(false);
  });
});

test.describe('coverage', () => {
  const [base] = fixtureCodeGroup.items;
  if (base === undefined || base.kind !== 'account') throw new Error('The code group holds one account.');
  const account = (id: string, change: Partial<OverviewAccount>): OverviewAccount => ({ ...base, id, ...change });
  const november = { from: '2026-11-01', to: '2026-11-30' };
  const today = '2026-11-18';

  test('covered when every synced account read the whole period to today', () => {
    const accounts = [
      account('a', { coveredFrom: '2026-09-01', through: '2026-11-18' }),
      account('b', { coveredFrom: '2026-10-15', through: '2026-11-20' }),
    ];
    expect(coverage(accounts, november, today)).toEqual({ state: 'covered' });
  });

  test('an account read through yesterday covers a period that runs to today', () => {
    // A sync never reads today, so right after one the period counts as synced.
    const synced = [account('a', { coveredFrom: '2026-09-01', through: '2026-11-17' })];
    expect(coverage(synced, november, today)).toEqual({ state: 'covered' });
    expect(monthCoverage(synced, '2026-11', today)).toBe('covered');
    const dayBehind = [account('a', { coveredFrom: '2026-09-01', through: '2026-11-16' })];
    expect(coverage(dayBehind, november, today)).toEqual({ state: 'partial', from: '2026-09-01', to: '2026-11-16' });
  });

  test('partial names the latest first day and the earliest last day', () => {
    const accounts = [
      account('a', { coveredFrom: '2026-11-04', through: '2026-11-18' }),
      account('b', { coveredFrom: '2026-09-01', through: '2026-11-12' }),
    ];
    expect(coverage(accounts, november, today)).toEqual({ state: 'partial', from: '2026-11-04', to: '2026-11-12' });
  });

  test('a detached account is left out', () => {
    const accounts = [
      account('a', { coveredFrom: '2026-09-01', through: '2026-11-18' }),
      account('detached', { coveredFrom: '2026-01-01', through: '2026-02-01', synced: false }),
    ];
    expect(coverage(accounts, november, today)).toEqual({ state: 'covered' });
    // With only detached accounts nothing can be judged.
    expect(coverage([account('detached', { synced: false, through: null, coveredFrom: null })], november, today)).toEqual({
      state: 'none',
    });
  });

  test('a synced account that never read makes the period not synced yet', () => {
    const accounts = [
      account('a', { coveredFrom: '2026-09-01', through: '2026-11-18' }),
      account('new', { coveredFrom: null, through: null }),
    ];
    expect(coverage(accounts, november, today)).toEqual({ state: 'partial', from: null, to: null });
  });

  test('disjoint synced ranges cover no day together and never name an inverted range', () => {
    const accounts = [
      account('a', { coveredFrom: '2026-05-01', through: '2026-06-30' }),
      account('b', { coveredFrom: '2026-09-01', through: '2026-11-18' }),
    ];
    expect(coverage(accounts, november, today)).toEqual({ state: 'partial', from: null, to: null });
    expect(coverageText(coverage(accounts, november, today), 'en-DE', today)).toBe('Not synced yet.');
    // No month overlaps an empty intersection, the gap between the ranges included.
    for (const month of ['2026-05', '2026-07', '2026-10']) expect(monthCoverage(accounts, month, today)).toBe('none');
  });

  test('a month is partly synced only when it overlaps the days every account covers', () => {
    const accounts = [
      account('a', { coveredFrom: '2026-09-16', through: '2026-11-16' }),
      account('b', { coveredFrom: '2026-08-01', through: '2026-11-16' }),
    ];
    // August is read by one account only.
    expect(monthCoverage(accounts, '2026-08', today)).toBe('none');
    expect(monthCoverage(accounts, '2026-09', today)).toBe('partial');
    expect(monthCoverage(accounts, '2026-10', today)).toBe('covered');
    expect(monthCoverage(accounts, '2026-11', today)).toBe('partial');
  });

  test('viewed accounts do not count', () => {
    const viewed = account('viewed', { role: 'viewer', coveredFrom: null, through: null });
    expect(coverage([account('a', { coveredFrom: '2026-09-01', through: '2026-11-18' }), viewed], november, today)).toEqual({
      state: 'covered',
    });
  });
});

test.describe('shaping', () => {
  const categories: CategoriesResponse['categories'] = [
    { id: 'transfer', name: 'Transfer', colour: 10, builtIn: 'transfer' },
    { id: 'groceries', name: 'Groceries', colour: 2, builtIn: null },
    { id: 'housing', name: 'Housing', colour: 3, builtIn: null },
    { id: 'books', name: 'Books', colour: 4, builtIn: null },
    { id: 'income', name: 'Side income', colour: 5, builtIn: null },
  ];
  const total = (categoryId: string | null, spentMinor: string, change: Partial<SpendingTotal> = {}): SpendingTotal => ({
    currency: 'EUR',
    categoryId,
    pending: false,
    spentMinor,
    count: 1,
    ...change,
  });
  const options = (change: Partial<ShapeOptions> = {}): ShapeOptions => ({
    currency: 'EUR',
    groupSmallShares: false,
    includePending: false,
    categories,
    ...change,
  });

  test('a negative total goes to income and stays out of the total and the shares', () => {
    const shaped = shapeSpending(
      [total('groceries', '6000'), total('housing', '4000'), total('income', '-50000', { count: 2 }), total(null, '0')],
      options(),
    );
    expect(shaped.totalMinor).toBe(10000n);
    expect(shaped.slices.map(({ key, minor, share }) => [key, minor, share])).toEqual([
      ['groceries', 6000n, 6000],
      ['housing', 4000n, 4000],
    ]);
    expect(shaped.income).toEqual([
      { key: 'income', label: 'Side income', categoryId: 'income', colour: 5, kind: 'category', minor: -50000n, share: 0, count: 2 },
    ]);
  });

  test('a 2.9 % category joins Other only when small shares are grouped', () => {
    const totals = [total('groceries', '6000', { count: 3 }), total(null, '3710', { count: 4 }), total('books', '290', { count: 5 })];
    expect(shapeSpending(totals, options()).slices.map(({ key }) => key)).toEqual(['groceries', 'uncategorized', 'books']);
    const grouped = shapeSpending(totals, options({ groupSmallShares: true }));
    expect(grouped.totalMinor).toBe(10000n);
    expect(grouped.slices).toEqual([
      { key: 'groceries', label: 'Groceries', categoryId: 'groceries', colour: 2, kind: 'category', minor: 6000n, share: 6000, count: 3 },
      {
        key: 'uncategorized',
        label: 'Uncategorized',
        categoryId: null,
        colour: null,
        kind: 'uncategorized',
        minor: 3710n,
        share: 3710,
        count: 4,
      },
      { key: 'other', label: 'Other', categoryId: null, colour: null, kind: 'other', minor: 290n, share: 290, count: 5 },
    ]);
    expect(grouped.grouped).toEqual(['books']);
    // Exactly 3 % stays its own slice.
    const edge = shapeSpending([total('groceries', '9700'), total('books', '300')], options({ groupSmallShares: true }));
    expect(edge.slices.map(({ key }) => key)).toEqual(['groceries', 'books']);
  });

  test('pending entries form their own slice, only when included', () => {
    const totals = [total('groceries', '7500'), total(null, '2500', { pending: true, count: 2 })];
    const without = shapeSpending(totals, options());
    expect(without.totalMinor).toBe(7500n);
    expect(without.slices.map(({ key }) => key)).toEqual(['groceries']);
    const included = shapeSpending(totals, options({ includePending: true }));
    expect(included.totalMinor).toBe(10000n);
    expect(included.slices.at(-1)).toEqual({
      key: 'pending',
      label: 'Pending',
      categoryId: null,
      colour: null,
      kind: 'pending',
      minor: 2500n,
      share: 2500,
      count: 2,
    });
  });

  test('two currencies: one at a time, the largest by default, ties alphabetical', () => {
    const totals = [
      total('groceries', '5000'),
      total('housing', '9000', { currency: 'CHF' }),
      total('books', '1000', { currency: 'CHF' }),
      total('income', '-90000', { currency: 'USD' }),
    ];
    expect(spendingCurrencies(totals)).toEqual(['CHF', 'EUR', 'USD']);
    expect(chooseCurrency(totals)).toBe('CHF');
    expect(chooseCurrency([total('groceries', '5000', { currency: 'USD' }), total('housing', '5000')])).toBe('EUR');
    expect(chooseCurrency([])).toBeNull();
    const chf = shapeSpending(totals, options({ currency: 'CHF' }));
    expect(chf.currency).toBe('CHF');
    expect(chf.totalMinor).toBe(10000n);
    expect(chf.slices.map(({ key }) => key)).toEqual(['housing', 'books']);
  });
});

test.describe('labels', () => {
  const span = (from: string, to: string, locale: string, withYear = false) =>
    new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      ...(withYear ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    }).formatRange(new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`));

  test('a range reads as the locale writes it, a single day once', () => {
    const today = '2026-11-18';
    expect(rangeText('2026-11-01', '2026-11-01', 'en-DE', '2026-11-01')).toBe(dayText('2026-11-01', 'en-DE', '2026-11-01'));
    for (const locale of ['en-DE', 'en-US', 'en-GB', 'de-DE']) {
      expect(rangeText('2026-11-01', '2026-11-18', locale, today)).toBe(span('2026-11-01', '2026-11-18', locale));
      expect(rangeText('2026-10-05', '2026-11-04', locale, today)).toBe(span('2026-10-05', '2026-11-04', locale));
    }
    // en-US puts the month first: never "1 to November 18".
    expect(rangeText('2026-11-01', '2026-11-18', 'en-US', today)).toMatch(/^November 1\D+18$/);
    // The year shows only when a day lies outside today's year.
    expect(rangeText('2025-12-01', '2026-01-31', 'en-DE', today)).toBe(span('2025-12-01', '2026-01-31', 'en-DE', true));
  });
});

test.describe('the rest', () => {
  test('lowest free colour slot, slot 1 when all are taken', () => {
    const taken = (slots: number[]) => slots.map((colour) => ({ colour }));
    expect(lowestFreeSlot(taken([10, 1, 2, 4]))).toBe(3);
    expect(lowestFreeSlot(taken([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBe(1);
    expect(categorySwatch(3)).toBe('bg-category-3');
  });

  test('the table query leaves out a blank search and all accounts', () => {
    const params = {
      from: '2026-11-01',
      to: '2026-11-30',
      accounts: null,
      search: '   ',
      filter: 'all',
      sort: 'newest',
      page: 1,
      limit: 25,
    } as const;
    expect(transactionsPageQuery(params)).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      filter: 'all',
      sort: 'newest',
      page: '1',
      limit: '25',
    });
    expect(transactionsPageQuery({ ...params, accounts: ['a', 'b'], search: ' 50% ', page: 2 })).toMatchObject({
      accounts: 'a,b',
      search: '50%',
      page: '2',
    });
  });

  test('category reasons have their own messages', () => {
    expect(messageFor('categoryNameInvalid')).toBe('Use a name of 1 to 100 characters, without tabs or line breaks.');
    expect(messageFor('categoryNameTaken')).toBe('You already have a category with this name.');
    expect(messageFor('colourInvalid')).toBe('Choose one of the ten colours.');
    expect(messageFor('categoryBuiltIn')).toBe('Transfer cannot be changed.');
    expect(messageFor('categoryLimitReached')).toBe('You already have 100 categories. Delete one to add another.');
  });
});
