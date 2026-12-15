import type { InferResponseType } from 'hono/client';
import type { Api } from '../../src/lib/api';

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
