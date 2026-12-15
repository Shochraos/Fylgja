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
