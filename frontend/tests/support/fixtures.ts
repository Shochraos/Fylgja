import type { InferResponseType } from 'hono/client';
import type { Api } from '../../src/lib/api';
import { todayInBerlin } from '../../src/lib/berlin-day';

// Mocked API answers, typed from the backend's routes through `AppType`, so a
// backend change to a response shape breaks the typecheck of these fixtures.

export type SetupResponse = InferResponseType<Api['api']['setup']['$get'], 200>;
export type AuthOptionsResponse = InferResponseType<Api['api']['auth']['options']['$get'], 200>;
export type MeResponse = InferResponseType<Api['api']['auth']['me']['$get'], 200>;
export type SignedInResponse = InferResponseType<Api['api']['auth']['login']['$post'], 200>;
export type BankLoginsResponse = InferResponseType<Api['api']['bank-logins']['$get'], 200>;
export type BankLogin = BankLoginsResponse['logins'][number];
export type ViewOptionsResponse = InferResponseType<Api['api']['preferences']['views'][':page']['$get'], 200>;
export type BankListingResponse = InferResponseType<Api['api']['bank-logins'][':id']['listing']['$get'], 200>;
export type ListingEntry = BankListingResponse['entries'][number];
export type ManualListingResponse = InferResponseType<Api['api']['manual-accounts']['$get'], 200>;
export type ManualBank = ManualListingResponse['banks'][number];
export type ManualAccount = ManualListingResponse['accounts'][number];
export type AdminSettingsResponse = InferResponseType<Api['api']['admin']['settings']['$get'], 200>;
export type AdminUsersResponse = InferResponseType<Api['api']['admin']['users']['$get'], 200>;
export type AdminUser = AdminUsersResponse['users'][number];
export type OverviewResponse = InferResponseType<Api['api']['overview']['$get'], 200>;
export type OverviewBankGroup = OverviewResponse['banks'][number];
export type CashBalanceResponse = InferResponseType<Api['api']['cash-balance']['$get'], 200>;
export type NetWorthHistoryResponse = InferResponseType<Api['api']['net-worth']['history']['$get'], 200>;
export type TransactionsResponse = InferResponseType<Api['api']['transactions']['$get'], 200>;
export type CategoriesResponse = InferResponseType<Api['api']['categories']['$get'], 200>;

export const fixtureUser: MeResponse['user'] = {
  id: '0b6c1a52-3f0e-4d7a-9c2b-5e8f1d4a7c01',
  username: 'testperson.alpha',
  displayName: 'Testperson Alpha',
  isAdmin: true,
  mustChangePassword: false,
  hasPassword: true,
  passwordChangedAt: '2026-11-02T09:15:00.000Z',
};

export const fixturePreferences: MeResponse['preferences'] = {
  locale: 'en-DE',
  weekStart: 'monday',
  theme: 'system',
  colourScheme: 'mono',
  startPage: 'dashboard',
  hideAmounts: false,
  compactTables: false,
};

export const fixtureMe: MeResponse = { user: fixtureUser, hasPhoto: false, preferences: fixturePreferences };

/** The fixture user without admin rights. */
export const fixtureMemberMe: MeResponse = { ...fixtureMe, user: { ...fixtureUser, isAdmin: false } };

export const fixtureAdminSettings: AdminSettingsResponse = {
  registrationOpen: false,
  oidc: null,
  productId: null,
  publicUrl: 'https://finance.example.test',
};

/** The signed-in admin first, then a member who signs in through OIDC and a disabled member. */
export const fixtureUsers: readonly AdminUser[] = [
  {
    id: fixtureUser.id,
    username: fixtureUser.username,
    displayName: fixtureUser.displayName,
    isAdmin: true,
    disabled: false,
    hasPassword: true,
    hasIdentity: false,
    createdAt: '2026-11-01T10:00:00.000Z',
  },
  {
    id: '6f2d8a10-7b3c-4e5d-9a1f-2c3b4d5e6f70',
    username: 'testperson.beta',
    displayName: 'Testperson Beta',
    isAdmin: false,
    disabled: false,
    hasPassword: true,
    hasIdentity: true,
    createdAt: '2026-11-20T08:30:00.000Z',
  },
  {
    id: '9c8b7a65-4d3e-4f2a-8b1c-0d9e8f7a6b5c',
    username: 'testperson.gamma',
    displayName: 'Testperson Gamma',
    isAdmin: false,
    disabled: true,
    hasPassword: false,
    hasIdentity: true,
    createdAt: '2026-12-03T17:45:00.000Z',
  },
];

export const fixtureLoginLabel = 'Alpha Household Banking';

export type FixtureLoginState =
  | 'synced'
  | 'syncing'
  | 'approvalNeeded'
  | 'failed'
  | 'neverSynced'
  | 'halted'
  | 'signInDue'
  | 'credentialsMissing'
  | 'interrupted'
  | 'noItems';

const lastComplete: BankLogin['lastRun'] = {
  kind: 'sync',
  startedAt: '2026-12-14T05:00:00.000Z',
  finishedAt: '2026-12-14T05:00:40.000Z',
  result: 'complete',
  reason: null,
};

const loginStates: Record<FixtureLoginState, Partial<BankLogin>> = {
  synced: {},
  syncing: { run: { kind: 'sync', startedAt: '2026-12-14T08:30:00.000Z' } },
  approvalNeeded: { approvalNeededSince: '2026-12-14T05:00:20.000Z', lastRun: { ...lastComplete, result: 'actionRequired' } },
  failed: { lastRun: { ...lastComplete, result: 'failed', reason: 'replyMalformed' } },
  neverSynced: { lastRun: null },
  halted: { authHalted: true, lastRun: { ...lastComplete, result: 'authHalted', reason: null } },
  signInDue: { webSignIn: { confirmedAt: '2026-09-17T10:00:00.000Z', dueAt: '2026-12-16T10:00:00.000Z', status: 'dueSoon' } },
  credentialsMissing: { credentials: 'missing', lastRun: null },
  interrupted: { interrupted: true },
  noItems: { accounts: [], lastRun: null },
};

/** One ING bank login of the fixture user, in the given sync state. */
export function fixtureLogin(state: FixtureLoginState): BankLogin {
  return {
    id: '5d2e8f14-7a3b-4c6d-8e9f-0a1b2c3d4e5f',
    bank: 'ing',
    label: fixtureLoginLabel,
    credentials: 'stored',
    authHalted: false,
    webSignIn: { confirmedAt: '2026-11-20T10:00:00.000Z', dueAt: '2027-02-18T10:00:00.000Z', status: 'ok' },
    interrupted: false,
    approvalNeededSince: null,
    run: null,
    lastRun: lastComplete,
    accounts: [
      {
        id: '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a',
        displayName: 'Alpha Everyday Account',
        iban: 'DE89370400440532013000',
        kind: 'checking',
        through: '2026-12-13',
        lastResult: 'complete',
        lastReason: null,
      },
    ],
    depots: [],
    sync: { enabled: false, time: '06:00' },
    ...loginStates[state],
  };
}

/**
 * What the bank listed for the fixture login: the tracked everyday account, a
 * savings account, a second current account without a kind, a depot and a
 * credit card the app cannot read. `tracked` is worked out by the bank mock.
 */
export const fixtureListing: readonly Omit<ListingEntry, 'tracked'>[] = [
  {
    position: 1,
    entryKind: 'account',
    iban: 'DE89370400440532013000',
    depotNumber: null,
    currency: 'EUR',
    bankKind: null,
    supported: true,
  },
  {
    position: 2,
    entryKind: 'account',
    iban: 'DE02120300000000202051',
    depotNumber: null,
    currency: 'EUR',
    bankKind: 'savings',
    supported: true,
  },
  {
    position: 3,
    entryKind: 'account',
    iban: 'DE75512108001245126199',
    depotNumber: null,
    currency: 'EUR',
    bankKind: null,
    supported: true,
  },
  { position: 4, entryKind: 'depot', iban: null, depotNumber: '5550001234', currency: 'EUR', bankKind: 'depot', supported: true },
  {
    position: 5,
    entryKind: 'account',
    iban: 'DE12500105170648489890',
    depotNumber: null,
    currency: 'EUR',
    bankKind: 'creditCard',
    supported: false,
  },
];

export const fixtureManualBank: ManualBank = { id: '3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'Testbank Depot' };

const manualOwner = { role: 'owner', sharedBy: null } as const;

/** Two accounts under the fixture manual bank, one without a bank, and one another user shares (not shown in settings). */
export const fixtureManualAccounts: readonly ManualAccount[] = [
  {
    ...manualOwner,
    id: '4b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e',
    bankId: fixtureManualBank.id,
    displayName: 'Alpha Broker',
    kind: 'securities',
    currency: 'EUR',
    latest: { day: '2026-11-03', amountMinor: '2431875', paidInMinor: '2000000' },
  },
  {
    ...manualOwner,
    id: '5c3d4e5f-6a7b-4c8d-8e9f-1a2b3c4d5e6f',
    bankId: fixtureManualBank.id,
    displayName: 'Alpha Savings Box',
    kind: 'savings',
    currency: 'EUR',
    latest: { day: '2026-10-28', amountMinor: '500000', paidInMinor: null },
  },
  {
    ...manualOwner,
    id: '6d4e5f6a-7b8c-4d9e-9f0a-2b3c4d5e6f7a',
    bankId: null,
    displayName: 'Alpha Cash Tin',
    kind: 'cash',
    currency: 'EUR',
    latest: null,
  },
  {
    id: '7e5f6a7b-8c9d-4e0f-8a1b-3c4d5e6f7a8b',
    role: 'viewer',
    sharedBy: { username: 'testperson.beta', displayName: 'Testperson Beta' },
    bankId: null,
    displayName: 'Beta Shared Pot',
    kind: 'savings',
    currency: 'EUR',
    latest: null,
  },
];

/** The manual-account listing behind the fixture overview's manual group: the fixture manual bank and its two accounts. */
export const fixtureManualListing: ManualListingResponse = {
  banks: [fixtureManualBank],
  accounts: fixtureManualAccounts.filter(({ bankId }) => bankId === fixtureManualBank.id),
};

// The dashboard's reads. Figures are synthetic; the cash balance follows the
// month it is asked for, so specs that open `/` on any real day get a chart.

const everydayAccountId = '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a';
const lastObserved = '2026-12-14T05:00:30.000Z';
const lastSynced = '2026-12-14T05:00:40.000Z';
const eur = (amountMinor: string) => ({ amountMinor, currency: 'EUR' });
const owned = { role: 'owner', sharedBy: null } as const;
const sharer = { username: 'testperson.beta', displayName: 'Testperson Beta' };

/** The IDs of the fixture depot and the manual savings box, which history points and the overview may leave out. */
export const fixtureDepotId = 'b3c4d5e6-7f8a-4b9c-8d1e-2f3a4b5c6d7e';
export const fixtureSavingsBoxId = '5c3d4e5f-6a7b-4c8d-8e9f-1a2b3c4d5e6f';

/** The fixture login's overview group: the everyday account, a savings account and a depot. */
export function fixtureLoginGroup(state: FixtureLoginState = 'synced'): OverviewBankGroup {
  const { accounts: _accounts, depots: _depots, ...login } = fixtureLogin(state);
  return {
    ...login,
    lastCompleteSync: lastSynced,
    subtotals: [eur('3221660')],
    items: [
      {
        ...owned,
        kind: 'account',
        id: everydayAccountId,
        accountKind: 'checking',
        displayName: 'Alpha Everyday Account',
        iban: 'DE89370400440532013000',
        currency: 'EUR',
        counted: true,
        balance: { ...eur('128450'), observedAt: lastObserved },
        monthChange: eur('-41210'),
        through: '2026-12-13',
        coveredFrom: '2026-09-16',
        synced: true,
        lastCompleteSync: lastSynced,
      },
      {
        ...owned,
        kind: 'account',
        id: 'a2b3c4d5-6e7f-4a8b-9c0d-1e2f3a4b5c6d',
        accountKind: 'savings',
        displayName: 'Alpha Savings Account',
        iban: 'DE02120300000000202051',
        currency: 'EUR',
        counted: true,
        balance: { ...eur('1250000'), observedAt: lastObserved },
        monthChange: eur('25000'),
        through: '2026-12-13',
        coveredFrom: '2026-09-16',
        synced: true,
        lastCompleteSync: lastSynced,
      },
      {
        ...owned,
        kind: 'depot',
        id: fixtureDepotId,
        displayName: 'Alpha Depot',
        depotNumber: '5550001234',
        counted: true,
        value: { ...eur('1843210'), statementDate: '2026-12-12' },
        paidIn: eur('1500000'),
        gain: eur('343210'),
        monthChange: eur('12050'),
        lastCompleteSync: lastSynced,
      },
    ],
  };
}

/** A joint account the fixture user co-owns and another user syncs: no login of the user's own. */
export const fixtureCodeGroup: OverviewBankGroup = {
  id: null,
  login: null,
  bankCode: '50010517',
  lastCompleteSync: '2026-12-13T05:10:00.000Z',
  subtotals: [eur('342000')],
  items: [
    {
      role: 'owner',
      sharedBy: sharer,
      kind: 'account',
      id: 'c4d5e6f7-8a9b-4c0d-9e2f-3a4b5c6d7e8f',
      accountKind: 'checking',
      displayName: 'Alpha Joint Account',
      iban: 'DE75512108001245126199',
      currency: 'EUR',
      counted: true,
      balance: { ...eur('342000'), observedAt: '2026-12-13T05:09:30.000Z' },
      monthChange: eur('-8000'),
      through: '2026-12-12',
      coveredFrom: '2026-09-15',
      synced: true,
      lastCompleteSync: '2026-12-13T05:10:00.000Z',
    },
  ],
};

export const fixtureManualGroup: OverviewResponse['manual'][number] = {
  bank: fixtureManualBank,
  lastEntryDay: '2026-11-03',
  subtotals: [eur('2931875')],
  items: [
    {
      ...owned,
      kind: 'manual',
      id: '4b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e',
      accountKind: 'securities',
      displayName: 'Alpha Broker',
      currency: 'EUR',
      counted: true,
      balance: { ...eur('2431875'), day: '2026-11-03' },
      paidIn: eur('2000000'),
      gain: eur('431875'),
      monthChange: eur('31875'),
    },
    {
      ...owned,
      kind: 'manual',
      id: fixtureSavingsBoxId,
      accountKind: 'savings',
      displayName: 'Alpha Savings Box',
      currency: 'EUR',
      counted: true,
      balance: { ...eur('500000'), day: '2026-10-28' },
      paidIn: null,
      gain: null,
      monthChange: eur('0'),
    },
  ],
};

export const fixtureSharedGroup: OverviewResponse['shared'][number] = {
  sharedBy: sharer,
  items: [
    {
      role: 'viewer',
      sharedBy: sharer,
      kind: 'account',
      id: 'd5e6f7a8-9b0c-4d1e-8f3a-4b5c6d7e8f90',
      accountKind: 'savings',
      displayName: 'Beta Holiday Account',
      iban: 'DE12500105170648489890',
      currency: 'EUR',
      counted: false,
      balance: { ...eur('91000'), observedAt: '2026-12-13T05:09:30.000Z' },
      monthChange: eur('4000'),
      through: '2026-12-12',
      coveredFrom: '2026-09-15',
      synced: true,
      lastCompleteSync: '2026-12-13T05:10:00.000Z',
    },
  ],
};

/** One held login, one co-owned account another user syncs, one manual bank and one share, all in EUR. */
export const fixtureOverview: OverviewResponse = {
  banks: [fixtureLoginGroup(), fixtureCodeGroup],
  manual: [fixtureManualGroup],
  shared: [fixtureSharedGroup],
  netWorth: {
    totals: [
      {
        currency: 'EUR',
        total: eur('6495535'),
        changeSinceMonthEnd: eur('19715'),
        split: {
          cash: eur('470450'),
          savings: eur('1750000'),
          investments: eur('4275085'),
          liabilities: null,
          other: null,
        },
      },
    ],
    missing: [],
    changeMissing: [],
  },
};

/** No bank group, no manual account and nothing shared: the dashboard's first run. */
export const fixtureEmptyOverview: OverviewResponse = {
  banks: [],
  manual: [],
  shared: [],
  netWorth: { totals: [], missing: [], changeMissing: [] },
};

function daysOf(month: string): string[] {
  const [year = 0, monthNumber = 0] = month.split('-').map(Number);
  const length = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return Array.from({ length }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`);
}

function monthBefore(month: string): string {
  const [year = 0, monthNumber = 0] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, monthNumber - 2, 1));
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** What the overview's default trend accounts, the owned checking accounts, hold together: the trend's balance today. */
const trendAccountsTotal = [...fixtureOverview.banks, ...fixtureOverview.shared]
  .flatMap((group) => group.items)
  .filter((item) => item.kind === 'account' && item.role === 'owner' && item.accountKind === 'checking')
  .reduce((sum, item) => sum + BigInt(item.kind === 'account' ? (item.balance?.amountMinor ?? '0') : '0'), 0n);

const dayLength = 86_400_000;
const dayNumberOf = (day: string) => Date.parse(`${day}T00:00:00Z`) / dayLength;

/** The trend accounts' net change on day number `n`: spending every day, the salary on the 27th. */
function movementOn(n: number): bigint {
  const salary = new Date(n * dayLength).getUTCDate() === 27 ? 210_000 : 0;
  return BigInt(salary - 3_150 - ((n * 7) % 5) * 1_240);
}

/** The end-of-day balance on `day`: the total held on `today`, less every change after `day`. */
function balanceOn(day: string, today: string): string {
  let balance = trendAccountsTotal;
  for (let n = dayNumberOf(day) + 1; n <= dayNumberOf(today); n += 1) balance -= movementOn(n);
  return balance.toString();
}

function balanceDays(month: string, today: string): CashBalanceResponse['days'] {
  return daysOf(month).map((day) => ({ day, amountMinor: day <= today ? balanceOn(day, today) : null }));
}

/**
 * The default trend accounts' cash balance for `month` (`YYYY-MM`): every day
 * through `today` known, later days `null`. Today's balance is the sum of their
 * balances in the overview, and each day follows on from the day before across
 * month ends, so the month before differs from this one.
 */
export function fixtureCashBalance(month: string, today: string = todayInBerlin()): CashBalanceResponse {
  return {
    month,
    currency: 'EUR',
    days: balanceDays(month, today),
    previousDays: balanceDays(monthBefore(month), today),
    current: { amountMinor: trendAccountsTotal.toString(), observedAt: `${today}T05:00:30.000Z` },
  };
}

/** `month` without a balance on any day, as before the first sync; `currency: null` means no account in the trend. */
export function fixtureEmptyCashBalance(month: string, currency: string | null = 'EUR'): CashBalanceResponse {
  const empty = (days: string[]) => days.map((day) => ({ day, amountMinor: null }));
  return { month, currency, days: empty(daysOf(month)), previousDays: empty(daysOf(monthBefore(month))), current: null };
}

/** `month` and the month before with `amountMinor` on every day: nothing moved the balance. */
export function fixtureFlatCashBalance(month: string, amountMinor: string): CashBalanceResponse {
  const flat = (days: string[]) => days.map((day) => ({ day, amountMinor }));
  return {
    month,
    currency: 'EUR',
    days: flat(daysOf(month)),
    previousDays: flat(daysOf(monthBefore(month))),
    current: { amountMinor, observedAt: lastObserved },
  };
}

/**
 * Twelve month ends and today: two before the first sync, then a first month
 * without the manual savings box and a later one without the depot.
 */
export const fixtureNetWorthHistory: NetWorthHistoryResponse = {
  points: [
    { day: '2025-12-31', totals: [], missing: [] },
    { day: '2026-01-31', totals: [], missing: [] },
    { day: '2026-02-28', totals: [eur('4620400')], missing: [fixtureSavingsBoxId] },
    { day: '2026-03-31', totals: [eur('5241800')], missing: [] },
    { day: '2026-04-30', totals: [eur('5198300')], missing: [] },
    { day: '2026-05-31', totals: [eur('3702150')], missing: [fixtureDepotId] },
    { day: '2026-06-30', totals: [eur('5402600')], missing: [] },
    { day: '2026-07-31', totals: [eur('5588100')], missing: [] },
    { day: '2026-08-31', totals: [eur('5731450')], missing: [] },
    { day: '2026-09-30', totals: [eur('5893200')], missing: [] },
    { day: '2026-10-31', totals: [eur('6120900')], missing: [] },
    { day: '2026-11-30', totals: [eur('6475820')], missing: [] },
    { day: '2026-12-14', totals: [eur('6495535')], missing: [] },
  ],
};

const transferCategoryId = 'e6f7a8b9-0c1d-4e2f-9a4b-5c6d7e8f9a01';
const groceriesCategoryId = 'f7a8b9c0-1d2e-4f3a-8b5c-6d7e8f9a0b12';
const housingCategoryId = '08b9c0d1-2e3f-4a4b-9c6d-7e8f9a0b1c23';

/** Transfer first, then the user's own categories by name. */
export const fixtureCategories: CategoriesResponse = {
  categories: [
    { id: transferCategoryId, name: 'Transfer', colour: 1, builtIn: 'transfer' },
    { id: groceriesCategoryId, name: 'Groceries', colour: 2, builtIn: null },
    { id: housingCategoryId, name: 'Housing', colour: 3, builtIn: null },
  ],
};

const everyday = { id: everydayAccountId, displayName: 'Alpha Everyday Account' };

/**
 * Two pending entries, then three booked ones, newest first; the second pending entry has only a value date and
 * shares its day with the first booked one, ahead of it. Seven bookings this month still lack a category.
 */
export const fixtureTransactions: TransactionsResponse = {
  uncategorized: 7,
  counts: { all: 5, uncategorized: 1, pending: 2 },
  transactions: [
    {
      kind: 'pending',
      account: everyday,
      position: 1,
      bookingDate: '2026-12-14',
      valueDate: '2026-12-14',
      amountMinor: '-2499',
      currency: 'EUR',
      description: 'Testshop Online',
    },
    {
      kind: 'pending',
      account: everyday,
      position: 2,
      bookingDate: null,
      valueDate: '2026-12-12',
      amountMinor: '-1250',
      currency: 'EUR',
      description: null,
    },
    {
      kind: 'booked',
      account: everyday,
      id: '19c0d1e2-3f4a-4b5c-8d7e-8f9a0b1c2d34',
      bookingDate: '2026-12-12',
      valueDate: '2026-12-12',
      amountMinor: '-6418',
      currency: 'EUR',
      description: 'Testmarkt Filiale 12',
      categoryId: groceriesCategoryId,
    },
    {
      kind: 'booked',
      account: everyday,
      id: '2ad1e2f3-4a5b-4c6d-9e8f-9a0b1c2d3e45',
      bookingDate: '2026-12-11',
      valueDate: '2026-12-11',
      amountMinor: '50000',
      currency: 'EUR',
      description: 'Transfer from Alpha Savings Account',
      categoryId: transferCategoryId,
    },
    {
      kind: 'booked',
      account: everyday,
      id: '3be2f3a4-5b6c-4d7e-8f9a-0b1c2d3e4f56',
      bookingDate: '2026-12-10',
      valueDate: '2026-12-10',
      amountMinor: '-89000',
      currency: 'EUR',
      description: 'Rent December',
      categoryId: null,
    },
  ],
};
