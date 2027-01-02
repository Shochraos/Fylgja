import { expect, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { transactionsPageQuery } from '../src/lib/category-reads';
import { askedAccounts, spendingAccounts } from '../src/lib/spending-accounts';
import { coverage, monthCoverage, type OverviewAccount } from '../src/lib/spending-coverage';
import { type FlowNode, shapeFlow } from '../src/lib/spending-flow';
import { coverageText, dayText, rangeText } from '../src/lib/spending-labels';
import { isReadableRange, overTimeMonths, type PeriodChoice, periodRange, recentMonths } from '../src/lib/spending-periods';
import { chooseCurrency, type ShapeOptions, type SpendingTotal, shapeSpending, spendingCurrencies } from '../src/lib/spending-shape';
import { type CategoriesResponse, fixtureCodeGroup } from './support/fixtures';

// The Categories page's rules without a page: periods, sync coverage, the
// shaping of spending totals into chart slices and into Flow, the table's query
// and the category reasons. The colour rules are in category-colour.spec.ts.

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

  test('the current month reads to its natural end, not to today', () => {
    expect(periodRange(month('2026-11'), '2026-11-18')).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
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
    { id: 'transfer', name: 'Transfer', colour: '#b0b257', builtIn: 'transfer' },
    { id: 'groceries', name: 'Groceries', colour: '#7eb771', builtIn: null },
    { id: 'housing', name: 'Housing', colour: '#d2a651', builtIn: null },
    { id: 'books', name: 'Books', colour: '#e58f6e', builtIn: null },
    { id: 'income', name: 'Side income', colour: '#b977b3', builtIn: null },
  ];
  const total = (categoryId: string | null, spentMinor: string, change: Partial<SpendingTotal> = {}): SpendingTotal => ({
    currency: 'EUR',
    categoryId,
    spentMinor,
    count: 1,
    ...change,
  });
  const options = (change: Partial<ShapeOptions> = {}): ShapeOptions => ({
    currency: 'EUR',
    groupSmallShares: false,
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
      {
        key: 'income',
        label: 'Side income',
        categoryId: 'income',
        colour: '#b977b3',
        kind: 'category',
        minor: -50000n,
        share: 0,
        count: 2,
      },
    ]);
  });

  test('a 2.9 % category joins Other only when small shares are grouped', () => {
    const totals = [total('groceries', '6000', { count: 3 }), total(null, '3710', { count: 4 }), total('books', '290', { count: 5 })];
    expect(shapeSpending(totals, options()).slices.map(({ key }) => key)).toEqual(['groceries', 'uncategorized', 'books']);
    const grouped = shapeSpending(totals, options({ groupSmallShares: true }));
    expect(grouped.totalMinor).toBe(10000n);
    expect(grouped.slices).toEqual([
      {
        key: 'groceries',
        label: 'Groceries',
        categoryId: 'groceries',
        colour: '#7eb771',
        kind: 'category',
        minor: 6000n,
        share: 6000,
        count: 3,
      },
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

test.describe('flow', () => {
  const [base] = fixtureCodeGroup.items;
  if (base === undefined || base.kind !== 'account') throw new Error('The code group holds one account.');
  const account = (id: string, displayName: string, accountKind: OverviewAccount['accountKind'] = 'checking'): OverviewAccount => ({
    ...base,
    id,
    displayName,
    accountKind,
  });
  const giro = account('giro', 'Girokonto');
  const card = account('card', 'Visa', 'creditCard');
  const unknown = account('unknown', 'Old account', null);
  const rainy = account('rainy', 'Rainy day', 'savings');
  const holiday = account('holiday', 'Holiday', 'savings');
  const categories: CategoriesResponse['categories'] = [{ id: 'food', name: 'Food', colour: '#7eb771', builtIn: null }];

  interface Month {
    readonly owned: readonly OverviewAccount[];
    readonly income?: bigint;
    readonly spending?: bigint;
    /** The transfers' net per account ID, in EUR. */
    readonly nets?: Readonly<Record<string, bigint>>;
  }

  const flowOf = ({ owned, income = 0n, spending = 0n, nets = {} }: Month) =>
    shapeFlow({
      shape: shapeSpending([{ currency: 'EUR', categoryId: 'food', spentMinor: String(spending), count: 1 }], {
        currency: 'EUR',
        groupSmallShares: true,
        categories,
      }),
      income: [
        { currency: 'EUR', incomeMinor: String(income), count: 1 },
        { currency: 'USD', incomeMinor: '77700', count: 1 },
      ],
      transfers: [
        ...Object.entries(nets).map(([accountId, net]) => ({ accountId, currency: 'EUR', netMinor: String(net) })),
        { accountId: 'giro', currency: 'USD', netMinor: '-88800' },
        { accountId: 'rainy', currency: 'USD', netMinor: '99900' },
      ],
      accounts: spendingAccounts(owned),
      groupSmallShares: true,
    });
  const rows = (nodes: readonly FlowNode[]) => nodes.map(({ label, minor }) => `${label} ${minor}`);
  const sumOf = (nodes: readonly FlowNode[]) => nodes.reduce((sum, { minor }) => sum + minor, 0n);

  test('the counted accounts are all but the savings accounts, or all when there is nothing else', () => {
    const split = spendingAccounts([giro, rainy, card, unknown, holiday]);
    expect(split).toEqual({ counted: [giro, card, unknown], savings: [rainy, holiday] });
    expect(askedAccounts(split)).toEqual(['giro', 'card', 'unknown']);
    // The API counts every owned account by itself.
    expect(askedAccounts(spendingAccounts([giro, card]))).toBeNull();
    expect(spendingAccounts([rainy, holiday])).toEqual({ counted: [rainy, holiday], savings: [] });
    expect(askedAccounts(spendingAccounts([rainy, holiday]))).toBeNull();
  });

  const months: readonly (readonly [string, Month, readonly string[], readonly string[]])[] = [
    [
      'income above spending',
      { owned: [giro], income: 900n, spending: 400n },
      ['Uncategorized 900'],
      ['Food 400', 'Left on Girokonto 500'],
    ],
    [
      'spending above income',
      { owned: [giro], income: 100n, spending: 400n },
      ['Uncategorized 100', 'From Girokonto balance 300'],
      ['Food 400'],
    ],
    ['income equal to spending', { owned: [giro], income: 400n, spending: 400n }, ['Uncategorized 400'], ['Food 400']],
    [
      'two counted accounts',
      { owned: [giro, card, rainy], income: 900n, spending: 400n },
      ['Uncategorized 900'],
      ['Food 400', 'Left over 500'],
    ],
    ['two counted accounts below zero', { owned: [giro, card], spending: 400n }, ['From balance 400'], ['Food 400']],
    [
      'one savings account gives and another takes',
      { owned: [giro, rainy, holiday], income: 100n, spending: 400n, nets: { giro: 250n, rainy: -300n, holiday: 50n } },
      ['Uncategorized 100', 'From Rainy day 300', 'From Girokonto balance 50'],
      ['Food 400', 'To Holiday 50'],
    ],
    [
      'an account the app does not read gives',
      { owned: [giro, rainy], spending: 400n, nets: { giro: 700n, rainy: -300n } },
      ['From Rainy day 300', 'From other accounts 400'],
      ['Food 400', 'Left on Girokonto 300'],
    ],
    [
      'an account the app does not read takes',
      { owned: [giro, rainy], income: 1000n, nets: { giro: -600n, rainy: 200n } },
      ['Uncategorized 1000'],
      ['To Rainy day 200', 'To other accounts 400', 'Left on Girokonto 400'],
    ],
    [
      'only the savings side is in Transfer',
      { owned: [giro, rainy], spending: 400n, nets: { rainy: -300n } },
      ['From Rainy day 300', 'From Girokonto balance 400'],
      ['Food 400', 'To other accounts 300'],
    ],
    [
      'savings accounts largest first, equal amounts in the order of the overview, small ones apart',
      {
        owned: [giro, account('a', 'A', 'savings'), account('b', 'B', 'savings'), account('c', 'C', 'savings')],
        income: 100_000n,
        spending: 100_000n,
        nets: { giro: 9n, a: -2n, b: -5n, c: -2n },
      },
      ['Uncategorized 100000', 'From B 5', 'From A 2', 'From C 2'],
      ['Food 100000', 'Left on Girokonto 9'],
    ],
    [
      'only savings accounts',
      { owned: [rainy, holiday], income: 50n, nets: { rainy: -300n, holiday: 100n } },
      ['Uncategorized 50', 'From balance 150'],
      ['To other accounts 200'],
    ],
    [
      'an account that left since the overview was read',
      { owned: [giro, rainy], income: 50n, nets: { giro: 100n, rainy: -100n, gone: -4000n } },
      ['Uncategorized 50', 'From Rainy day 100'],
      ['Left on Girokonto 150'],
    ],
  ];
  for (const [name, month, left, right] of months) {
    test(name, () => {
      const flow = flowOf(month);
      expect(rows(flow.left)).toEqual(left);
      expect(rows(flow.right)).toEqual(right);
      expect([sumOf(flow.left), sumOf(flow.right)]).toEqual([flow.middle.minor, flow.middle.minor]);
    });
  }

  test('both sides equal Total for every sign of income less spending, savings and other transfers', () => {
    const signs = [-(2n ** 60n) - 1n, -30n, 0n, 30n, 2n ** 60n + 1n];
    for (const income of [0n, 40n, 2n ** 60n])
      for (const spending of [0n, 40n, 2n ** 61n])
        for (const counted of signs)
          for (const first of signs)
            for (const second of signs) {
              const nets = { giro: counted, rainy: first, holiday: second };
              const { left, middle, right } = flowOf({ owned: [giro, rainy, holiday], income, spending, nets });
              const what = `${income} ${spending} ${counted} ${first} ${second}`;
              expect([sumOf(left), sumOf(right)], what).toEqual([middle.minor, middle.minor]);
              expect(
                [...left, ...right].every(({ minor }) => minor > 0n),
                what,
              ).toBe(true);
            }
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
    expect(messageFor('colourInvalid')).toBe('Enter a hex colour, for example #3b82f6.');
    expect(messageFor('categoryBuiltIn')).toBe('Transfer cannot be changed.');
    expect(messageFor('categoryLimitReached')).toBe('You already have 100 categories. Delete one to add another.');
  });
});
