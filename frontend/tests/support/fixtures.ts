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
export type DepotLatestResponse = InferResponseType<Api['api']['depots'][':id']['latest']['$get'], 200>;
export type DepotHolding = DepotLatestResponse['holdings'][number];
export type CashBalanceResponse = InferResponseType<Api['api']['cash-balance']['$get'], 200>;
export type NetWorthHistoryResponse = InferResponseType<Api['api']['net-worth']['history']['$get'], 200>;
export type TransactionsResponse = InferResponseType<Api['api']['transactions']['$get'], 200>;
export type CategoriesResponse = InferResponseType<Api['api']['categories']['$get'], 200>;
export type ForecastDaysResponse = InferResponseType<Api['api']['forecast']['days']['$get'], 200>;
export type ForecastUpcomingResponse = InferResponseType<Api['api']['forecast']['upcoming']['$get'], 200>;
export type ForecastEntry = Extract<ForecastUpcomingResponse, { status: 'ready' }>['entries'][number];
export type ForecastResponse = InferResponseType<Api['api']['forecast']['$get'], 200>;
export type ReadyForecastResponse = Extract<ForecastResponse, { status: 'ready' }>;
export type ForecastAssumptions = InferResponseType<Api['api']['forecast']['assumptions']['$get'], 200>['assumptions'];
export type PlannedEventsResponse = InferResponseType<Api['api']['forecast']['events']['$get'], 200>;
export type PlannedEventFixture = PlannedEventsResponse['events'][number];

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
  productId: 'FYLGJA-TEST',
  forecastModel: true,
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
const savingsAccountId = 'a2b3c4d5-6e7f-4a8b-9c0d-1e2f3a4b5c6d';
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
        afterPending: null,
        monthChange: eur('-41210'),
        through: '2026-12-13',
        coveredFrom: '2026-09-16',
        synced: true,
        lastCompleteSync: lastSynced,
      },
      {
        ...owned,
        kind: 'account',
        id: savingsAccountId,
        accountKind: 'savings',
        displayName: 'Alpha Savings Account',
        iban: 'DE02120300000000202051',
        currency: 'EUR',
        counted: true,
        balance: { ...eur('1250000'), observedAt: lastObserved },
        afterPending: null,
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

function holding(position: number, name: string | null, quantity: string, amountMinor: string | null): DepotHolding {
  return {
    position,
    isin: `XX00000000${String(position).padStart(2, '0')}`,
    wkn: null,
    name,
    quantity,
    quantityKind: 'units',
    price: null,
    priceKind: null,
    priceCurrency: null,
    priceDate: null,
    value: amountMinor === null ? null : eur(amountMinor),
    acquisitionPrice: null,
    acquisitionCurrency: null,
  };
}

/** The newest statement of the fixture depot, by position; its holdings add up to the overview's value of the depot. */
export const fixtureDepotLatest: DepotLatestResponse = {
  statement: { id: '7', statementDate: '2026-12-12', observedAt: lastSynced, total: eur('1843210'), holdingCount: 4 },
  holdings: [
    { ...holding(1, 'Example Bond 2030', '1000', '101250'), quantityKind: 'nominal' },
    holding(2, 'Example World ETF', '12.5', '1152750'),
    holding(3, 'Example Small Caps ETF', '1', '176900'),
    holding(4, 'Example Energy Shares', '40', '412310'),
  ],
};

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
      afterPending: null,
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
      afterPending: null,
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
        afterPending: null,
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

/** A credit card account of the fixture login, without a balance yet. */
export const fixtureCreditCard: Extract<OverviewBankGroup['items'][number], { kind: 'account' }> = {
  ...owned,
  kind: 'account',
  id: 'f8a9b0c1-2d3e-4f4a-8b5c-6d7e8f9a0b1c',
  accountKind: 'creditCard',
  displayName: 'Alpha Credit Card',
  iban: 'DE44500105175407324931',
  currency: 'EUR',
  counted: true,
  balance: null,
  afterPending: null,
  monthChange: null,
  through: null,
  coveredFrom: null,
  synced: true,
  lastCompleteSync: null,
};

/** The fixture overview with the credit card in the login's group. */
export const fixtureCreditCardOverview: OverviewResponse = {
  ...fixtureOverview,
  banks: fixtureOverview.banks.map((group, index) => (index === 0 ? { ...group, items: [...group.items, fixtureCreditCard] } : group)),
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

/** The overview's default trend accounts: the owned checking accounts. */
const trendAccounts = [...fixtureOverview.banks, ...fixtureOverview.shared]
  .flatMap((group) => group.items)
  .flatMap((item) => (item.kind === 'account' && item.role === 'owner' && item.accountKind === 'checking' ? [item] : []));

/** What the default trend accounts hold together: the trend's balance today. */
const trendAccountsTotal = trendAccounts.reduce((sum, item) => sum + BigInt(item.balance?.amountMinor ?? '0'), 0n);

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
  return daysOf(month).map((day) => ({ day, amountMinor: day < today ? balanceOn(day, today) : null }));
}

/**
 * The default trend accounts' cash balance for `month` (`YYYY-MM`) as a sync on
 * `today` leaves it: every day before `today` known, today and later days `null`,
 * because reads end yesterday. `current` is today's balance, the sum of their
 * balances in the overview, and each day follows on from the day before across
 * month ends, so the month before differs from this one.
 */
export function fixtureCashBalance(month: string, today: string = todayInBerlin()): CashBalanceResponse {
  return {
    month,
    currency: 'EUR',
    days: balanceDays(month, today),
    previousDays: balanceDays(monthBefore(month), today),
    current: { amountMinor: trendAccountsTotal.toString(), observedAt: `${today}T05:00:30.000Z`, afterPendingMinor: null },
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
    current: { amountMinor, observedAt: lastObserved, afterPendingMinor: null },
  };
}

/** The salary the forecast expects on the 27th: the inflow `movementOn` books that day. */
const salarySourceId = '7e6d5c4b3a294180';

function salaryOn(day: string): ForecastEntry {
  return { day, kind: 'income', name: 'Salary', amountMinor: '210000', accountId: everydayAccountId, sourceId: salarySourceId };
}

/** The projected end-of-day cash on `day` after `today`: the trend's balance today, carried on by the same daily movement. */
function projectedOn(day: string, today: string): string {
  let balance = trendAccountsTotal;
  for (let n = dayNumberOf(today) + 1; n <= dayNumberOf(day); n += 1) balance += movementOn(n);
  return balance.toString();
}

type ForecastDay = Extract<ForecastDaysResponse, { status: 'ready' }>['days'][number];
type DayEntry = ForecastDay['entries'][number];

/** The lines of `fixtureMonthlyBookings` that the days show as monthly entries; every other line is an `other` booking. */
const recurringLines: Readonly<Record<string, DayEntry['kind']>> = {
  'Alpha Employer Salary': 'income',
  'Testenergie Power': 'payment',
  'Testbahn Monthly Pass': 'payment',
  'Teststream Video': 'payment',
  'Rent <Month>': 'payment',
  'Testversicherung Home': 'payment',
  'Testwasser Utility': 'payment',
  'Transfer from Alpha Savings Account': 'transfer',
};

/** The API's order of a day's entries: by kind, then name, then source. */
const dayEntryOrder: readonly DayEntry['kind'][] = ['income', 'payment', 'transfer', 'planned', 'other'];

function byKindThenName(a: DayEntry, b: DayEntry): number {
  const kinds = dayEntryOrder.indexOf(a.kind) - dayEntryOrder.indexOf(b.kind);
  if (kinds !== 0) return kinds;
  return `${a.name} ${a.sourceId}` < `${b.name} ${b.sourceId}` ? -1 : 1;
}

/** The trend accounts' bookings of `month` up to `today` as the days' entries, by day. */
function bookedDayEntries(month: string, today: string): ReadonlyMap<string, DayEntry[]> {
  const byDay = new Map<string, DayEntry[]>();
  for (const entry of fixtureEntries({ from: `${month}-01`, to: daysOf(month).at(-1) ?? today }, today)) {
    if (entry.kind !== 'booked' || !trendAccounts.some(({ id }) => id === entry.account.id)) continue;
    const name = entry.description ?? '';
    // The rent's line carries the month's name.
    const kind = recurringLines[name.replace(/^Rent .+$/, 'Rent <Month>')] ?? 'other';
    const { bookingDate: day, amountMinor } = entry;
    byDay.set(day, [...(byDay.get(day) ?? []), { day, kind, name, amountMinor, accountId: entry.account.id, sourceId: entry.id }]);
  }
  for (const entries of byDay.values()) entries.sort(byKindThenName);
  return byDay;
}

type CashMethod = ReadyForecastResponse['cash'];

/** The days a path of the model reaches after its last balance day. */
const pathDays = 180;

/** The model's path from the three months of balances up to the day before `today`, replayed once. */
export function fixtureModelCash(today: string = todayInBerlin()): Extract<CashMethod, { method: 'model' }> {
  const through = shiftedDay(today, -1);
  return {
    method: 'model',
    model: 'chronos-3-mini@beab35ff',
    madeAt: `${today}T04:00:00.000Z`,
    through,
    until: shiftedDay(through, pathDays),
    historyMonths: 3,
    accuracy: { forecasts: 1, averageMissMinor: '18000' },
  };
}

/** What makes the cash under the stored `basis`: the model, or the averages when the user chose one. */
function cashMethodOf(basis: ForecastAssumptions['spendingBasis'], today: string): CashMethod {
  return basis === 'automatic' ? fixtureModelCash(today) : { method: 'rules', reason: 'basisChosen' };
}

/** The likely range around the projected cash of `day`: €6 a day below and €9 above; none without a path or after its end. */
function rangeOn(day: string, today: string, cash: CashMethod): ForecastDay['range'] {
  if (cash.method !== 'model' || day > cash.until) return null;
  const middle = BigInt(projectedOn(day, today));
  const age = BigInt(dayNumberOf(day) - dayNumberOf(cash.through));
  return { lowMinor: (middle - 600n * age).toString(), highMinor: (middle + 900n * age).toString() };
}

/**
 * The days of `month` for the default trend accounts, seen on `today`: up to today the balance of `fixtureCashBalance`
 * (`trendAccountsTotal` today) with the bookings of `fixtureEntries`, then the cash those balances would reach, with
 * the salary on the 27th. `lowest` is the earliest lowest day, after today in today's month. Because `fixtureEntries`
 * moves the later days of today's month to today, today holds far more than five bookings unless the month is nearly
 * over; no other day holds more than two. `cash` says what projects the days, by default the model with its range.
 */
export function fixtureForecastDays(
  month: string,
  today: string = todayInBerlin(),
  cash: CashMethod = fixtureModelCash(today),
): ForecastDaysResponse {
  const cashOn = (day: string) => (day > today ? projectedOn(day, today) : balanceOn(day, today));
  const booked = bookedDayEntries(month, today);
  const days = daysOf(month).map((day): ForecastDay => {
    const expected = day.endsWith('-27') ? [salaryOn(day)] : [];
    const entries = day > today ? expected : (booked.get(day) ?? []);
    return { day, booked: day <= today, cashMinor: cashOn(day), range: day > today ? rangeOn(day, today, cash) : null, entries };
  });
  let lowest: { day: string; amountMinor: string } | null = null;
  for (const { day, booked: past, cashMinor } of days) {
    if (cashMinor === null || (past && month === today.slice(0, 7))) continue;
    if (lowest === null || BigInt(cashMinor) < BigInt(lowest.amountMinor)) lowest = { day, amountMinor: cashMinor };
  }
  const startMinor = cashOn(shiftedDay(`${month}-01`, -1));
  return { status: 'ready', currency: 'EUR', month, cash, startMinor, days, lowest };
}

/** The next five salaries from tomorrow on, the first of them the next income. */
export function fixtureForecastUpcoming(today: string = todayInBerlin()): ForecastUpcomingResponse {
  const entries: ForecastEntry[] = [];
  for (let month = today.slice(0, 7); entries.length < 5; month = monthAfter(month)) {
    const day = `${month}-27`;
    if (day > today) entries.push(salaryOn(day));
  }
  return { status: 'ready', currency: 'EUR', entries, nextIncome: entries[0] ?? null };
}

/** The forecast's answer before two complete months of history. */
export const fixtureNotEnoughHistory = { status: 'notEnoughHistory', completeMonths: 1, requiredMonths: 2 } as const;

/** `month` (`YYYY-MM`) moved by `count` months. */
function monthsOn(month: string, count: number): string {
  const [year = 0, monthNumber = 0] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + count, 1)).toISOString().slice(0, 7);
}

const carServiceEventId = '8a7b6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c5d';
const bonusEventId = '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e';

/**
 * Two planned events seen on `today`, by day: a yearly bonus that started a year before its next day, the 15th five
 * months on, and a car service once, on the 10th two months on.
 */
export function fixturePlannedEvents(today: string = todayInBerlin()): PlannedEventFixture[] {
  const month = today.slice(0, 7);
  const bonusMonth = monthsOn(month, 5 - 12);
  return [
    { id: bonusEventId, name: 'Alpha Employer Bonus', day: `${bonusMonth}-15`, amountMinor: '120000', currency: 'EUR', repeat: 'yearly' },
    {
      id: carServiceEventId,
      name: 'Testgarage Car Service',
      day: `${monthsOn(month, 2)}-10`,
      amountMinor: '-65000',
      currency: 'EUR',
      repeat: 'once',
    },
  ];
}

/** The overview's EUR net worth and its investments: where the forecast starts. */
const [startTotal] = fixtureOverview.netWorth.totals;
const startNetWorth = BigInt(startTotal?.total.amountMinor ?? '0');
const startInvestments = BigInt(startTotal?.split.investments?.amountMinor ?? '0');

/** The spending bases of two and a half synced months: last month and three months, not twelve. */
const fixtureBases: ReadyForecastResponse['bases'] = [
  { basis: 'lastMonth', available: true, incomeMinor: '210000', spendingMinor: '172530' },
  { basis: '3m', available: true, incomeMinor: '210000', spendingMinor: '168900' },
  { basis: '12m', available: false, incomeMinor: null, spendingMinor: null },
];

/** The basis the stored one falls back to when it lacks history: the longest available, as the API chooses. */
function effectiveBasis(stored: ForecastAssumptions['spendingBasis']): ReadyForecastResponse['basis'] {
  const available = fixtureBases.filter(({ available }) => available).map(({ basis }) => basis);
  return available.find((basis) => basis === stored) ?? available.at(-1) ?? 'lastMonth';
}

/** The days of the planned events after `today` through `lastDay`, as the API repeats them. */
function eventDays(events: readonly PlannedEventFixture[], today: string, lastDay: string): string[] {
  const days: string[] = [];
  for (const event of events) {
    const candidates =
      event.repeat === 'once'
        ? [event.day]
        : Array.from({ length: Number(lastDay.slice(0, 4)) - Number(today.slice(0, 4)) + 1 }, (_, index) => {
            const day = `${Number(today.slice(0, 4)) + index}${event.day.slice(4)}`;
            return day.endsWith('-02-29') && !daysOf(day.slice(0, 7)).includes(day) ? day.replace('-29', '-28') : day;
          }).filter((day) => day >= event.day);
    days.push(...candidates.filter((day) => day > today && day <= lastDay));
  }
  return days;
}

/** The planned events' order in the API's answers: by day, then name, then ID. */
export function byDayThenName(a: PlannedEventFixture, b: PlannedEventFixture): number {
  const left = [a.day, a.name, a.id];
  const right = [b.day, b.name, b.id];
  const index = left.findIndex((value, position) => value !== right[position]);
  if (index === -1) return 0;
  return (left[index] ?? '') < (right[index] ?? '') ? -1 : 1;
}

/** The return in hundredths of a percent: `"5.25"` → 525. */
function returnHundredths(rate: string): bigint {
  const negative = rate.startsWith('-');
  const [whole = '0', fraction = ''] = rate.replace('-', '').split('.');
  const hundredths = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return negative ? -hundredths : hundredths;
}

type ForecastMonthFigures = ReadyForecastResponse['months'][number];

interface ProjectedCash {
  readonly months: ForecastMonthFigures[];
  readonly lowest: { readonly day: string; readonly amountMinor: string } | null;
}

/**
 * The current month and the next `months`: the cash of each day after `today` from the movement `fixtureForecastDays`
 * draws (`projectedOn`), the net worth moving with the cash plus a simple monthly return on the investments, and a
 * range that widens by €15 a day. Planned events count in their month but move no figure, so the month tiles stay in
 * step with the calendar's days.
 */
function projectedMonths(months: number, today: string, settings: FixtureForecastSettings): ProjectedCash {
  const startCash = trendAccountsTotal;
  const listed = Array.from({ length: months + 1 }, (_, index) => monthsOn(today.slice(0, 7), index));
  const lastDay = daysOf(listed.at(-1) ?? today.slice(0, 7)).at(-1) ?? today;
  const planned = eventDays(settings.events, today, lastDay);
  const warning = settings.assumptions.cashWarningMinor;
  const rate = returnHundredths(settings.assumptions.investmentReturn);
  let cash = startCash;
  let daysAhead = 0n;
  let previous = { netWorth: startNetWorth, cash: startCash };
  let lowest: ProjectedCash['lowest'] = null;
  const figures = listed.map((month, index): ForecastMonthFigures => {
    const cashByDay: string[] = [];
    let low: { day: string; amountMinor: string } | null = null;
    for (const day of daysOf(month).filter((day) => day > today)) {
      cash += movementOn(dayNumberOf(day));
      daysAhead += 1n;
      cashByDay.push(cash.toString());
      if (low === null || cash < BigInt(low.amountMinor)) low = { day, amountMinor: cash.toString() };
    }
    if (low !== null && (lowest === null || BigInt(low.amountMinor) < BigInt(lowest.amountMinor))) lowest = low;
    const cashLow = low ?? { day: today, amountMinor: startCash.toString() };
    const growth = (startInvestments * rate * BigInt(index)) / 120_000n;
    const netWorth = startNetWorth + (cash - startCash) + growth;
    const half = 1_500n * daysAhead;
    const monthFigures: ForecastMonthFigures = {
      month,
      current: index === 0,
      netWorthMinor: netWorth.toString(),
      changeMinor: (netWorth - previous.netWorth).toString(),
      lowMinor: (netWorth - half).toString(),
      highMinor: (netWorth + half).toString(),
      investmentGrowthMinor: growth.toString(),
      cashStartMinor: previous.cash.toString(),
      cashEndMinor: cash.toString(),
      cashByDayMinor: cashByDay,
      cashLow,
      belowWarning: warning !== null && BigInt(cashLow.amountMinor) < BigInt(warning),
      plannedEvents: planned.filter((day) => day.startsWith(month)).length,
    };
    previous = { netWorth, cash };
    return monthFigures;
  });
  return { months: figures, lowest };
}

/** The month of the earliest day a trend account is covered from: the first one the calendar reaches. */
const fixtureFirstMonth = (trendAccounts.flatMap(({ coveredFrom }) => coveredFrom ?? []).sort()[0] ?? '').slice(0, 7);

/** The salary as the forecast lists it: the one monthly payment of the default fixture. */
const salaryPayment: ReadyForecastResponse['recurring'][number] = {
  id: salarySourceId,
  accountId: everydayAccountId,
  kind: 'income',
  name: 'Salary',
  amountMinor: '210000',
  dayOfMonth: 27,
  cash: true,
  choice: null,
};

/** Monthly payments in the API's order, with a long payee name, a dismissed one and one that leaves an account outside the cash. */
export const fixturePayments: ReadyForecastResponse['recurring'] = [
  {
    id: '1f0e9d8c7b6a5948',
    accountId: everydayAccountId,
    kind: 'payment',
    name: 'Rent',
    amountMinor: '-90000',
    dayOfMonth: 1,
    cash: true,
    choice: null,
  },
  {
    id: '2a1b0c9d8e7f6a5b',
    accountId: everydayAccountId,
    kind: 'payment',
    name: 'Old gym',
    amountMinor: '-2500',
    dayOfMonth: 3,
    cash: true,
    choice: 'dismissed',
  },
  {
    id: '3b2c1d0e9f8a7b6c',
    accountId: savingsAccountId,
    kind: 'payment',
    name: 'Savings plan',
    amountMinor: '-15000',
    dayOfMonth: 5,
    cash: false,
    choice: null,
  },
  {
    id: '4c3d2e1f0a9b8c7d',
    accountId: everydayAccountId,
    kind: 'payment',
    name: 'Testversicherung Household and Liability Insurance AG',
    amountMinor: '-4210',
    dayOfMonth: 20,
    cash: true,
    choice: null,
  },
  { ...salaryPayment, choice: 'confirmed' },
];

/** What the forecast reads besides the movement: the stored assumptions and planned events. */
export interface FixtureForecastSettings {
  readonly assumptions: ForecastAssumptions;
  readonly events: readonly PlannedEventFixture[];
}

/**
 * The default assumptions seen on `today`: the automatic basis, no income set, a 5 % return, and a
 * cash warning on the next €100 above the lowest cash of the current and the next month, so exactly the month with
 * that low (each later month's low lies higher) is below the warning.
 */
export function fixtureAssumptions(today: string = todayInBerlin()): ForecastAssumptions {
  const base: ForecastAssumptions = { spendingBasis: 'automatic', monthlyIncomeMinor: null, investmentReturn: '5', cashWarningMinor: null };
  const lows = projectedMonths(1, today, { assumptions: base, events: [] }).months.map(({ cashLow }) => BigInt(cashLow.amountMinor));
  let low = trendAccountsTotal;
  for (const [index, amount] of lows.entries()) if (index === 0 || amount < low) low = amount;
  return { ...base, cashWarningMinor: ((low / 10_000n + 1n) * 10_000n).toString() };
}

/**
 * The forecast of the current month and the next `months` for the default trend accounts, seen on `today`: starting at
 * the overview's EUR net worth and the trend accounts' cash, with the cash of every day as `fixtureForecastDays` has
 * it, the bases of `fixtureBases` and the basis the stored one falls back to, and `settings`' assumptions and events.
 */
export function fixtureForecast(
  months: number,
  today: string = todayInBerlin(),
  settings: FixtureForecastSettings = { assumptions: fixtureAssumptions(today), events: fixturePlannedEvents(today) },
): ReadyForecastResponse {
  const { assumptions, events } = settings;
  const projected = projectedMonths(months, today, settings);
  const basis = effectiveBasis(assumptions.spendingBasis);
  const figures = fixtureBases.find((entry) => entry.basis === basis);
  const cash = cashMethodOf(assumptions.spendingBasis, today);
  // As in the API, an assumed income counts only while the averages make the cash.
  const incomeMinor = (cash.method === 'rules' ? assumptions.monthlyIncomeMinor : null) ?? figures?.incomeMinor ?? '0';
  const spendingMinor = figures?.spendingMinor ?? '0';
  const savedMinor = (BigInt(incomeMinor) - BigInt(spendingMinor)).toString();
  const horizon = projected.months.at(-1);
  if (horizon === undefined) throw new RangeError('A forecast lists at least the current month.');
  return {
    status: 'ready',
    currency: 'EUR',
    today,
    firstMonth: fixtureFirstMonth,
    start: {
      netWorthMinor: startNetWorth.toString(),
      cashMinor: trendAccountsTotal.toString(),
      investmentsMinor: startInvestments.toString(),
    },
    cash,
    missing: [],
    bases: fixtureBases,
    basis,
    assumptions,
    incomeMinor,
    spendingMinor,
    savedMinor,
    months: projected.months,
    summary: {
      netWorthMinor: horizon.netWorthMinor,
      changeMinor: (BigInt(horizon.netWorthMinor) - startNetWorth).toString(),
      lowMinor: horizon.lowMinor,
      highMinor: horizon.highMinor,
      savedPerMonthMinor: savedMinor,
      investmentGrowthMinor: horizon.investmentGrowthMinor,
      lowestCash: projected.lowest ?? { day: today, amountMinor: trendAccountsTotal.toString() },
    },
    recurring: [salaryPayment],
    plannedEvents: [...events].sort(byDayThenName),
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
const eatingOutCategoryId = '1ac0d1e2-3f4a-4b5c-9d6e-8f9a0b1c2d34';
const transportCategoryId = '2bd1e2f3-4a5b-4c6d-8e7f-9a0b1c2d3e45';
const subscriptionsCategoryId = '3ce2f3a4-5b6c-4d7e-9f8a-0b1c2d3e4f56';

/** Transfer first, in the colour the server gives it, then the user's own categories by name. */
export const fixtureCategories: CategoriesResponse = {
  categories: [
    { id: transferCategoryId, name: 'Transfer', colour: '#b0b257', builtIn: 'transfer' },
    { id: eatingOutCategoryId, name: 'Eating out', colour: '#e58f6e', builtIn: null },
    { id: groceriesCategoryId, name: 'Groceries', colour: '#7eb771', builtIn: null },
    { id: housingCategoryId, name: 'Housing', colour: '#d2a651', builtIn: null },
    { id: subscriptionsCategoryId, name: 'Subscriptions', colour: '#18ada0', builtIn: null },
    { id: transportCategoryId, name: 'Transport', colour: '#b977b3', builtIn: null },
  ],
};

export type TransactionEntry = TransactionsResponse['transactions'][number];
export type BookedEntry = Extract<TransactionEntry, { kind: 'booked' }>;
export type PendingEntry = Extract<TransactionEntry, { kind: 'pending' }>;
export type SpendingResponse = InferResponseType<Api['api']['spending']['$get'], 200>;
export type SpendingTotal = SpendingResponse['totals'][number];
export type UncategorizedIncome = SpendingResponse['uncategorizedIncome'][number];
export type AccountTransfers = SpendingResponse['transfers'][number];
export type MonthlySpendingResponse = InferResponseType<Api['api']['spending']['monthly']['$get'], 200>;

const everyday = { id: everydayAccountId, displayName: 'Alpha Everyday Account' };
const savings = { id: savingsAccountId, displayName: 'Alpha Savings Account' };
const joint = { id: 'c4d5e6f7-8a9b-4c0d-9e2f-3a4b5c6d7e8f', displayName: 'Alpha Joint Account' };

/**
 * The bank accounts whose bookings the transactions and spending mocks list: the everyday and savings accounts of the
 * fixture login's group and the joint account of the code group, all owned or co-owned. The shared holiday account is
 * only viewed, so it lists nothing.
 */
export const fixtureBookingAccounts: readonly { readonly id: string; readonly displayName: string }[] = [everyday, savings, joint];

const groceriesBookingId = '19c0d1e2-3f4a-4b5c-8d7e-8f9a0b1c2d34';
const transferBookingId = '2ad1e2f3-4a5b-4c6d-9e8f-9a0b1c2d3e45';
const rentBookingId = '3be2f3a4-5b6c-4d7e-8f9a-0b1c2d3e4f56';

/**
 * Two pending entries, then three booked ones, newest first; the server counts both pending entries on today, so
 * they stand before every booking, and the second has only a value date. Seven bookings this month still lack a category. The
 * dashboard's recent list on 14 Dec 2026: the booked entries are lines of `fixtureMonthlyBookings` in December 2026
 * with the same IDs, and the pending entries are `fixtureEntries`' pending entries on that day.
 */
export const fixtureTransactions: TransactionsResponse = {
  uncategorized: 7,
  counts: { all: 5, uncategorized: 1, automatic: 0, pending: 2 },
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
      counterparty: null,
      bankReference: null,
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
      counterparty: null,
      bankReference: null,
    },
    {
      kind: 'booked',
      account: everyday,
      id: groceriesBookingId,
      bookingDate: '2026-12-12',
      valueDate: '2026-12-12',
      amountMinor: '-6418',
      currency: 'EUR',
      description: 'Testmarkt Filiale 12',
      counterparty: 'Testmarkt GmbH',
      bankReference: 'TM-0012-4711',
      categoryId: groceriesCategoryId,
      categorySource: 'user',
      suggestedCategoryId: null,
      goal: null,
    },
    {
      kind: 'booked',
      account: everyday,
      id: transferBookingId,
      bookingDate: '2026-12-11',
      valueDate: '2026-12-11',
      amountMinor: '50000',
      currency: 'EUR',
      description: 'Transfer from Alpha Savings Account',
      counterparty: null,
      bankReference: null,
      categoryId: transferCategoryId,
      categorySource: 'user',
      suggestedCategoryId: null,
      goal: null,
    },
    {
      kind: 'booked',
      account: everyday,
      id: rentBookingId,
      bookingDate: '2026-12-10',
      valueDate: '2026-12-10',
      amountMinor: '-89000',
      currency: 'EUR',
      description: 'Rent December',
      counterparty: null,
      bankReference: null,
      categoryId: null,
      categorySource: null,
      suggestedCategoryId: null,
      goal: null,
    },
  ],
};

interface MonthlyBooking {
  readonly day: number;
  readonly account: { readonly id: string; readonly displayName: string };
  readonly description: string;
  readonly amountMinor: string;
  readonly categoryId: string | null;
  readonly counterparty?: string;
  readonly bankReference?: string;
}

/**
 * The bookings of every month, by day of the month; `<Month>` becomes the month's name. 32 lines over three accounts:
 * income and spending without a category, a Transfer pair, and five categories, one of them (Subscriptions) under 3 %
 * of a month's spending.
 */
export const fixtureMonthlyBookings: readonly MonthlyBooking[] = [
  { day: 1, account: everyday, description: 'Alpha Employer Salary', amountMinor: '310000', categoryId: null },
  { day: 1, account: joint, description: 'Testenergie Power', amountMinor: '-8900', categoryId: housingCategoryId },
  { day: 2, account: everyday, description: 'Testmarkt Filiale 3', amountMinor: '-4235', categoryId: groceriesCategoryId },
  { day: 2, account: everyday, description: 'Testbahn Monthly Pass', amountMinor: '-5800', categoryId: transportCategoryId },
  { day: 3, account: everyday, description: 'Teststream Video', amountMinor: '-999', categoryId: subscriptionsCategoryId },
  { day: 3, account: joint, description: 'Biomarkt Example', amountMinor: '-3120', categoryId: groceriesCategoryId },
  { day: 4, account: everyday, description: 'Café Muster', amountMinor: '-680', categoryId: eatingOutCategoryId },
  { day: 5, account: everyday, description: 'Testapotheke', amountMinor: '-1495', categoryId: null },
  { day: 5, account: joint, description: 'Testmarkt Filiale 12', amountMinor: '-2780', categoryId: groceriesCategoryId },
  { day: 6, account: everyday, description: 'Pizzeria Beispiel', amountMinor: '-3450', categoryId: eatingOutCategoryId },
  { day: 7, account: everyday, description: 'Bookshop Example', amountMinor: '-1899', categoryId: null },
  { day: 8, account: everyday, description: 'Testtank Station', amountMinor: '-6120', categoryId: transportCategoryId },
  { day: 8, account: joint, description: 'Testmarkt Filiale 3', amountMinor: '-5110', categoryId: groceriesCategoryId },
  { day: 9, account: everyday, description: 'Refund Testshop Online', amountMinor: '2499', categoryId: null },
  { day: 10, account: everyday, description: 'Rent <Month>', amountMinor: '-89000', categoryId: null },
  { day: 11, account: everyday, description: 'Transfer from Alpha Savings Account', amountMinor: '50000', categoryId: transferCategoryId },
  { day: 11, account: savings, description: 'Transfer to Alpha Everyday Account', amountMinor: '-50000', categoryId: transferCategoryId },
  {
    day: 12,
    account: everyday,
    description: 'Testmarkt Filiale 12',
    amountMinor: '-6418',
    categoryId: groceriesCategoryId,
    counterparty: 'Testmarkt GmbH',
    bankReference: 'TM-0012-4711',
  },
  { day: 15, account: everyday, description: 'Testkino Ticket', amountMinor: '-2400', categoryId: null },
  { day: 15, account: joint, description: 'Biomarkt Example', amountMinor: '-2675', categoryId: groceriesCategoryId },
  { day: 16, account: everyday, description: 'Burger Example', amountMinor: '-1590', categoryId: eatingOutCategoryId },
  { day: 17, account: everyday, description: 'Testbahn Ticket', amountMinor: '-2990', categoryId: transportCategoryId },
  { day: 18, account: everyday, description: 'Testmarkt Filiale 3', amountMinor: '-3895', categoryId: groceriesCategoryId },
  { day: 19, account: everyday, description: 'Hardware Example Store', amountMinor: '-4999', categoryId: null },
  { day: 20, account: joint, description: 'Testversicherung Home', amountMinor: '-1850', categoryId: housingCategoryId },
  { day: 21, account: everyday, description: 'Café Muster', amountMinor: '-720', categoryId: eatingOutCategoryId },
  { day: 22, account: everyday, description: 'Testmarkt Filiale 12', amountMinor: '-5320', categoryId: groceriesCategoryId },
  { day: 24, account: everyday, description: 'Testkleidung Shop', amountMinor: '-7990', categoryId: null },
  { day: 25, account: savings, description: 'Interest Alpha Savings Account', amountMinor: '312', categoryId: null },
  { day: 26, account: everyday, description: 'Restaurant Example', amountMinor: '-4860', categoryId: eatingOutCategoryId },
  { day: 27, account: everyday, description: 'Testmarkt Filiale 3', amountMinor: '-4410', categoryId: groceriesCategoryId },
  { day: 28, account: joint, description: 'Testwasser Utility', amountMinor: '-2900', categoryId: housingCategoryId },
];

/** December 2026's lines that the dashboard's recent list shows keep its booking IDs. */
const decemberIds: Readonly<Record<number, string>> = { 14: rentBookingId, 15: transferBookingId, 17: groceriesBookingId };

const monthName = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' });

/** A fixed ID per month and line; IDs of later months sort after earlier ones. */
function bookingIdOf(month: string, line: number): string {
  if (month === '2026-12') {
    const fixed = decemberIds[line];
    if (fixed !== undefined) return fixed;
  }
  return `0f000000-0000-4000-8000-${month.replace('-', '')}${String(line).padStart(6, '0')}`;
}

function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  for (let month = from; month <= to; month = monthAfter(month)) months.push(month);
  return months;
}

function monthAfter(month: string): string {
  const [year = 0, monthNumber = 0] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, monthNumber, 1));
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}`;
}

function shiftedDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * dayLength).toISOString().slice(0, 10);
}

/** The bookings of `month` as of `today`: none after today's month, and in today's month each day at most today. */
function bookingsOf(month: string, today: string): BookedEntry[] {
  const todayMonth = today.slice(0, 7);
  if (month > todayMonth) return [];
  const days = daysOf(month);
  const lastDay = month === todayMonth ? Number(today.slice(8, 10)) : days.length;
  const [year = 0, monthNumber = 0] = month.split('-').map(Number);
  const name = monthName.format(new Date(Date.UTC(year, monthNumber - 1, 1)));
  return fixtureMonthlyBookings.map((line, index) => {
    const day = `${month}-${String(Math.min(line.day, lastDay)).padStart(2, '0')}`;
    return {
      kind: 'booked',
      account: line.account,
      id: bookingIdOf(month, index),
      bookingDate: day,
      valueDate: day,
      amountMinor: line.amountMinor,
      currency: 'EUR',
      description: line.description.replace('<Month>', name),
      counterparty: line.counterparty ?? null,
      bankReference: line.bankReference ?? null,
      categoryId: line.categoryId,
      categorySource: line.categoryId === null ? null : 'user',
      suggestedCategoryId: null,
      goal: null,
    };
  });
}

/** The pending entries as of `today`: a purchase today and one with only a value date two days before. */
function pendingOf(today: string): PendingEntry[] {
  return [
    {
      kind: 'pending',
      account: everyday,
      position: 1,
      bookingDate: today,
      valueDate: today,
      amountMinor: '-2499',
      currency: 'EUR',
      description: 'Testshop Online',
      counterparty: null,
      bankReference: null,
    },
    {
      kind: 'pending',
      account: everyday,
      position: 2,
      bookingDate: null,
      valueDate: shiftedDay(today, -2),
      amountMinor: '-1250',
      currency: 'EUR',
      description: null,
      counterparty: null,
      bankReference: null,
    },
  ];
}

/**
 * The earliest `coveredFrom` among the owned, synced accounts of `fixtureOverview` (15 Sep 2026): no booking is
 * older, so no month the overview leaves wholly unsynced holds bookings, and September is the one partly synced month.
 */
const firstCoveredDay = [...fixtureOverview.banks, ...fixtureOverview.shared]
  .flatMap((group) => group.items)
  .flatMap((item) =>
    item.kind === 'account' && item.role === 'owner' && item.synced && item.coveredFrom !== null ? [item.coveredFrom] : [],
  )
  .sort()[0];

/** The day the server lists an entry on: a booked entry's booking date, and `today` for every pending entry. */
export function entryDay(entry: TransactionEntry, today: string): string {
  return entry.kind === 'pending' ? today : entry.bookingDate;
}

/**
 * Every booked and pending entry from `from` to `to` (both included) as of `today`, unordered. Each month up to
 * today's carries the 32 lines of `fixtureMonthlyBookings`, none before the overview's first covered day (15 Sep
 * 2026, so September holds only its later lines); in today's month the days after today move to today, so
 * the current month always fills two table pages of 25. With `from`/`to` the whole range of the request, the
 * transactions and spending mocks answer from this one list.
 */
export function fixtureEntries(range: { readonly from: string; readonly to: string }, today: string = todayInBerlin()): TransactionEntry[] {
  const booked = monthsBetween(range.from.slice(0, 7), range.to.slice(0, 7))
    .flatMap((month) => bookingsOf(month, today))
    .filter((entry) => firstCoveredDay === undefined || entry.bookingDate >= firstCoveredDay);
  return [...booked, ...pendingOf(today)].filter((entry) => entryDay(entry, today) >= range.from && entryDay(entry, today) <= range.to);
}

/**
 * What the spending routes answer for `entries`: per currency and category the net outflow and the number of
 * bookings; Uncategorized only from outgoing bookings; pending entries, Transfer and zero totals left out.
 */
export function fixtureSpendingTotals(entries: readonly TransactionEntry[], transferId: string = transferCategoryId): SpendingTotal[] {
  const totals = new Map<string, SpendingTotal>();
  for (const entry of entries) {
    if (entry.kind === 'pending') continue;
    const amount = BigInt(entry.amountMinor);
    const { categoryId } = entry;
    if (categoryId === transferId) continue;
    if (categoryId === null && amount >= 0n) continue;
    const key = `${entry.currency}/${categoryId}`;
    const before = totals.get(key);
    const spent = (before === undefined ? 0n : BigInt(before.spentMinor)) - amount;
    totals.set(key, {
      currency: entry.currency,
      categoryId,
      spentMinor: spent.toString(),
      count: (before?.count ?? 0) + 1,
    });
  }
  return [...totals.values()].filter(({ spentMinor }) => spentMinor !== '0');
}

/**
 * What `GET /api/spending` answers as `uncategorizedIncome` for these entries, as the server sums it: per currency
 * the incoming uncategorised bookings; zero sums left out; sorted by currency.
 */
export function fixtureUncategorizedIncome(entries: readonly TransactionEntry[]): UncategorizedIncome[] {
  const sums = new Map<string, UncategorizedIncome>();
  for (const entry of entries) {
    if (entry.kind === 'pending' || entry.categoryId !== null) continue;
    const amount = BigInt(entry.amountMinor);
    if (amount <= 0n) continue;
    const before = sums.get(entry.currency);
    const income = (before === undefined ? 0n : BigInt(before.incomeMinor)) + amount;
    sums.set(entry.currency, {
      currency: entry.currency,
      incomeMinor: income.toString(),
      count: (before?.count ?? 0) + 1,
    });
  }
  return [...sums.values()].sort((left, right) => (left.currency < right.currency ? -1 : 1));
}

/**
 * What `GET /api/spending` answers as `transfers` for these entries: per account and currency the signed sum of the
 * bookings in Transfer, zero sums left out, sorted by currency and account ID.
 */
export function fixtureTransfers(entries: readonly TransactionEntry[], transferId: string = transferCategoryId): AccountTransfers[] {
  const sums = new Map<string, AccountTransfers>();
  for (const entry of entries) {
    if (entry.kind === 'pending' || entry.categoryId !== transferId) continue;
    const key = `${entry.currency} ${entry.account.id}`;
    const net = BigInt(sums.get(key)?.netMinor ?? '0') + BigInt(entry.amountMinor);
    sums.set(key, { accountId: entry.account.id, currency: entry.currency, netMinor: net.toString() });
  }
  return [...sums]
    .filter(([, { netMinor }]) => netMinor !== '0')
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([, transfers]) => transfers);
}
