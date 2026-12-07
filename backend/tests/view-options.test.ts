import { describe, expect, test } from 'bun:test';
import {
  type CategoriesOptions,
  type DashboardOptions,
  defaultViewOptions,
  parseViewOptions,
  readViewOptions,
  sameCurrency,
  viewPages,
} from '../src/preferences/view-options';

const first = '0e5f2a3c-1b2d-4e5f-8a9b-0c1d2e3f4a5b';
const second = '7d1e9b4a-2c3d-4e5f-9a8b-1c2d3e4f5a6b';
const refused = { reason: 'viewOptionsInvalid' } as const;

const dashboard: DashboardOptions = {
  panelOpen: true,
  trendAccounts: null,
  showProjection: true,
  compareLastMonth: true,
  shadeWeekends: true,
  countInvestments: true,
  subtractCreditCards: true,
  history: '12m',
  sections: { recentTransactions: true, comingUp: true },
};

const categories: CategoriesOptions = { panelOpen: true, groupSmallShares: true, includePending: false };

function without(options: object, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(options).filter(([field]) => field !== key));
}

function idNumber(index: number): string {
  return `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`;
}

describe('viewPages', () => {
  test('lists the two pages', () => {
    expect(viewPages).toEqual(['dashboard', 'categories']);
  });
});

describe('defaultViewOptions', () => {
  test('answers the dashboard defaults', () => {
    expect(defaultViewOptions('dashboard')).toEqual(dashboard);
  });

  test('answers the categories defaults', () => {
    expect(defaultViewOptions('categories')).toEqual(categories);
  });

  test('answers a fresh object each time', () => {
    const options = defaultViewOptions('dashboard');
    options.sections.comingUp = false;
    expect(defaultViewOptions('dashboard').sections.comingUp).toBe(true);
  });
});

describe('parseViewOptions', () => {
  test('accepts a whole dashboard object', () => {
    const options: DashboardOptions = {
      ...dashboard,
      panelOpen: false,
      trendAccounts: [first],
      history: 'all',
      sections: { recentTransactions: false, comingUp: true },
    };
    expect(parseViewOptions('dashboard', options)).toEqual({ options });
  });

  test('accepts a whole categories object', () => {
    const options: CategoriesOptions = { panelOpen: false, groupSmallShares: false, includePending: true };
    expect(parseViewOptions('categories', options)).toEqual({ options });
  });

  test.each(['6m', '12m', '24m', 'all'] as const)('accepts history %s', (history) => {
    expect(parseViewOptions('dashboard', { ...dashboard, history })).toEqual({ options: { ...dashboard, history } });
  });

  test('lowercases and de-duplicates trend accounts in first-seen order', () => {
    const options = { ...dashboard, trendAccounts: [second.toUpperCase(), first, second] };
    expect(parseViewOptions('dashboard', options)).toEqual({ options: { ...dashboard, trendAccounts: [second, first] } });
  });

  test('accepts twenty trend accounts and twenty-one after duplicates collapse', () => {
    const twenty = Array.from({ length: 20 }, (_, index) => idNumber(index));
    expect(parseViewOptions('dashboard', { ...dashboard, trendAccounts: twenty })).toEqual({
      options: { ...dashboard, trendAccounts: twenty },
    });
    expect(parseViewOptions('dashboard', { ...dashboard, trendAccounts: [...twenty, twenty[0]] })).toEqual({
      options: { ...dashboard, trendAccounts: twenty },
    });
  });

  test.each<[string, unknown]>([
    ['twenty-one trend accounts', { ...dashboard, trendAccounts: Array.from({ length: 21 }, (_, index) => idNumber(index)) }],
    ['no trend accounts', { ...dashboard, trendAccounts: [] }],
    ['a trend account that is no GUID', { ...dashboard, trendAccounts: ['abc'] }],
    ['an unknown field', { ...dashboard, layout: 'wide' }],
    ['an unknown history', { ...dashboard, history: '3m' }],
    ['a non-boolean switch', { ...dashboard, shadeWeekends: 'yes' }],
    ['an unknown section', { ...dashboard, sections: { recentTransactions: true, comingUp: true, budget: true } }],
    ['a missing section', { ...dashboard, sections: { recentTransactions: true } }],
    ['a non-object', 'dashboard'],
    ['null', null],
  ])('refuses %s on the dashboard', (_case, input) => {
    expect(parseViewOptions('dashboard', input)).toEqual(refused);
  });

  test.each(Object.keys(dashboard))('refuses a dashboard object without %s', (key) => {
    expect(parseViewOptions('dashboard', without(dashboard, key))).toEqual(refused);
  });

  test.each(Object.keys(categories))('refuses a categories object without %s', (key) => {
    expect(parseViewOptions('categories', without(categories, key))).toEqual(refused);
  });

  test('refuses dashboard fields on the categories page', () => {
    expect(parseViewOptions('categories', dashboard)).toEqual(refused);
    expect(parseViewOptions('categories', { panelOpen: true, groupSmallShares: true })).toEqual(refused);
  });
});

describe('readViewOptions', () => {
  const readable = new Set([first, second]);

  test('reads a non-object stored value as the defaults', () => {
    expect(readViewOptions('dashboard', null, readable)).toEqual(dashboard);
    expect(readViewOptions('dashboard', 'broken', readable)).toEqual(dashboard);
    expect(readViewOptions('dashboard', [true], readable)).toEqual(dashboard);
    expect(readViewOptions('categories', 7, readable)).toEqual(categories);
  });

  test('keeps the other fields when one field was renamed', () => {
    const { includePending: _dropped, ...rest } = { ...categories, groupSmallShares: false, includePending: true };
    expect(readViewOptions('categories', { ...rest, showPending: true }, readable)).toEqual({
      panelOpen: true,
      groupSmallShares: false,
      includePending: false,
    });
  });

  test('defaults only the field that no longer parses and drops unknown fields', () => {
    const stored = { ...dashboard, panelOpen: false, history: '3m', trendAccounts: [first], legacy: 1 };
    expect(readViewOptions('dashboard', stored, readable)).toEqual({ ...dashboard, panelOpen: false, trendAccounts: [first] });
  });

  test('merges the two section switches one by one', () => {
    expect(readViewOptions('dashboard', { sections: { recentTransactions: false, comingUp: 'no' } }, readable)).toEqual({
      ...dashboard,
      sections: { recentTransactions: false, comingUp: true },
    });
    expect(readViewOptions('dashboard', { sections: 'none' }, readable)).toEqual(dashboard);
  });

  test('drops a trend account the user can no longer read', () => {
    expect(readViewOptions('dashboard', { trendAccounts: [first, second] }, new Set([second]))).toEqual({
      ...dashboard,
      trendAccounts: [second],
    });
  });

  test('reads null when no trend account is left', () => {
    expect(readViewOptions('dashboard', { trendAccounts: [first] }, new Set())).toEqual(dashboard);
  });

  test('normalises stored trend accounts before the readability check', () => {
    expect(readViewOptions('dashboard', { trendAccounts: [first.toUpperCase(), first] }, readable)).toEqual({
      ...dashboard,
      trendAccounts: [first],
    });
  });

  test('defaults stored trend accounts that no longer parse', () => {
    expect(readViewOptions('dashboard', { trendAccounts: ['abc'] }, readable)).toEqual(dashboard);
  });
});

describe('sameCurrency', () => {
  const currencyOf = new Map([
    [first, 'EUR'],
    [second, 'USD'],
    [idNumber(1), 'EUR'],
  ]);

  test('accepts accounts that share one currency', () => {
    expect(sameCurrency([first, idNumber(1)], currencyOf)).toBe(true);
    expect(sameCurrency([second], currencyOf)).toBe(true);
  });

  test('refuses accounts with two currencies', () => {
    expect(sameCurrency([first, second], currencyOf)).toBe(false);
  });

  test('refuses an account without a known currency', () => {
    expect(sameCurrency([first, idNumber(2)], currencyOf)).toBe(false);
  });
});
