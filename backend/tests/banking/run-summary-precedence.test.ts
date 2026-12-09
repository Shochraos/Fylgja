import { describe, expect, test } from 'bun:test';
import type { DepotOutcome, DepotSyncResult } from '../../src/banking/depot-sync';
import type { DepotReadResult, FailureReason } from '../../src/banking/fints/types';
import type { LoginListResult } from '../../src/banking/login-listing';
import type { AccountOutcome, LoginSyncResult } from '../../src/banking/login-sync';
import { type RunSummary, summarizeListing, summarizeSync } from '../../src/banking/run-summary';
import type { SyncResult } from '../../src/banking/sync';

const zeroBalance = { kind: 'booked', amountMinor: 0n, currency: 'EUR', observedAt: '2026-03-15T08:00:00.000Z' } as const;
const zeroClosing = { day: '2026-03-14', amountMinor: 0n, currency: 'EUR' } as const;
const completeResult: SyncResult = {
  kind: 'complete',
  added: 0,
  bookings: [],
  newBookings: [],
  balance: zeroBalance,
  pending: [],
  closingBalance: zeroClosing,
};
const statement = { statementDate: '2026-03-14', holdings: [] };

type DepotRead = Exclude<DepotReadResult, { kind: 'complete' }>;

const accountOutcome = (accountKey: string, result: SyncResult): AccountOutcome => ({ accountKey, result });
const unreadAccount = (accountKey: string): AccountOutcome => ({ accountKey, result: { kind: 'notRead' } });
const depot = (depotKey: string, result: DepotRead): DepotOutcome => ({ depotKey, result });
const savedDepotOutcome = (depotKey: string): DepotOutcome => ({ depotKey, result: { kind: 'saved', statement } });
const undeliveredDepot = (depotKey: string, reason: FailureReason): DepotOutcome => ({
  depotKey,
  result: { kind: 'deliveryFailed', reason },
});
const unreadDepot = (depotKey: string): DepotOutcome => ({ depotKey, result: { kind: 'notRead' } });

const syncedLogin = (...accounts: AccountOutcome[]): LoginSyncResult => ({ kind: 'synced', accounts });
const depotsSynced = (...depots: DepotOutcome[]): DepotSyncResult => ({ kind: 'synced', depots });

const completeAccount = accountOutcome('giro', completeResult);
const savedDepot = savedDepotOutcome('depot');

const completeRun: RunSummary = { result: 'complete', reason: null, approvalRequested: false };
const partialRun = (reason: RunSummary['reason']): RunSummary => ({ result: 'partial', reason, approvalRequested: false });
const failedRun = (reason: RunSummary['reason']): RunSummary => ({ result: 'failed', reason, approvalRequested: false });

describe('run summary', () => {
  const halted = (reason: RunSummary['reason'] = null): RunSummary => ({ result: 'authHalted', reason, approvalRequested: false });
  const recovery: RunSummary = { result: 'recoveryRequired', reason: 'interruptedRun', approvalRequested: false };
  const busy: RunSummary = { result: 'busy', reason: null, approvalRequested: false };
  const approval: RunSummary = { result: 'actionRequired', reason: 'approvalRequired', approvalRequested: true };
  const interrupted = { kind: 'recoveryRequired', reason: 'interruptedRun' } as const;
  const rows: readonly [string, LoginSyncResult, DepotSyncResult | undefined, RunSummary][] = [
    [
      'accounts and depots that all completed',
      syncedLogin(completeAccount, accountOutcome('savings', completeResult)),
      depotsSynced(savedDepot),
      completeRun,
    ],
    ['completed accounts without depots', syncedLogin(completeAccount), undefined, completeRun],
    ['no accounts and no depots', syncedLogin(), undefined, completeRun],
    [
      'an incomplete account with an account-scoped reason',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'incomplete', reason: 'windowSkipsCheckpoint' })),
      undefined,
      partialRun('windowSkipsCheckpoint'),
    ],
    [
      'a failed account with an account-scoped reason',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'failed', reason: 'accountNotFound' })),
      undefined,
      partialRun('accountNotFound'),
    ],
    [
      'an ambiguous account with an account-scoped reason',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'ambiguous', reason: 'committedBookingMissing' })),
      undefined,
      partialRun('committedBookingMissing'),
    ],
    [
      'an undelivered account',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'deliveryFailed', reason: 'deliveryFailed' })),
      undefined,
      partialRun('deliveryFailed'),
    ],
    [
      'an unread account after an account-scoped failure',
      syncedLogin(accountOutcome('giro', { kind: 'failed', reason: 'accountNotSupported' }), unreadAccount('savings')),
      undefined,
      partialRun('accountNotSupported'),
    ],
    [
      'an incomplete account with a login-scoped reason',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'incomplete', reason: 'transportFailed' })),
      undefined,
      failedRun('transportFailed'),
    ],
    [
      'a failed account with a login-scoped reason',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'failed', reason: 'readerThrew' })),
      undefined,
      failedRun('readerThrew'),
    ],
    [
      'an ambiguous account with a login-scoped reason',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'ambiguous', reason: 'stateWriteFailed' })),
      undefined,
      failedRun('stateWriteFailed'),
    ],
    [
      'an undelivered account with a login-scoped reason',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'deliveryFailed', reason: 'unexpectedError' })),
      undefined,
      failedRun('unexpectedError'),
    ],
    [
      'unread accounts after a login-scoped account failure',
      syncedLogin(
        completeAccount,
        accountOutcome('savings', { kind: 'incomplete', reason: 'transportFailed' }),
        unreadAccount('third'),
        unreadAccount('fourth'),
      ),
      undefined,
      failedRun('transportFailed'),
    ],
    [
      'a failed depot with a reason outside the depot-scoped ones',
      syncedLogin(completeAccount),
      depotsSynced(savedDepot, depot('second', { kind: 'failed', authRejected: false, reason: 'transportFailed' })),
      failedRun('transportFailed'),
    ],
    [
      'an incomplete depot with a reason outside the depot-scoped ones',
      syncedLogin(completeAccount),
      depotsSynced(savedDepot, depot('second', { kind: 'incomplete', reason: 'readResultInvalid' })),
      failedRun('readResultInvalid'),
    ],
    [
      'login-scoped reasons in accounts and depots, where the first account one wins',
      syncedLogin(
        accountOutcome('giro', { kind: 'incomplete', reason: 'lookbackExceeded' }),
        accountOutcome('savings', { kind: 'failed', reason: 'replyMalformed' }),
        accountOutcome('third', { kind: 'incomplete', reason: 'transportFailed' }),
      ),
      depotsSynced(depot('depot', { kind: 'failed', authRejected: false, reason: 'unexpectedBankAnswer' })),
      failedRun('replyMalformed'),
    ],
    [
      'a login-scoped depot reason after account-scoped account reasons',
      syncedLogin(accountOutcome('giro', { kind: 'incomplete', reason: 'lookbackExceeded' })),
      depotsSynced(depot('depot', { kind: 'failed', authRejected: false, reason: 'unexpectedBankAnswer' })),
      failedRun('unexpectedBankAnswer'),
    ],
    [
      'a busy account after a login-scoped account failure',
      syncedLogin(accountOutcome('giro', { kind: 'failed', reason: 'transportFailed' }), accountOutcome('savings', { kind: 'busy' })),
      undefined,
      busy,
    ],
    ['an unread account without an earlier reason', syncedLogin(completeAccount, unreadAccount('savings')), undefined, partialRun(null)],
    ['an unread first account', syncedLogin(unreadAccount('giro')), undefined, partialRun(null)],
    ['an unread depot without an earlier reason', syncedLogin(completeAccount), depotsSynced(unreadDepot('depot')), partialRun(null)],
    [
      'account-scoped reasons in accounts and depots, where the first account one wins',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'incomplete', reason: 'lookbackExceeded' })),
      depotsSynced(depot('depot', { kind: 'incomplete', reason: 'depotIncomplete' })),
      partialRun('lookbackExceeded'),
    ],
    [
      'an incomplete depot with a depot-scoped reason',
      syncedLogin(completeAccount),
      depotsSynced(savedDepot, depot('second', { kind: 'incomplete', reason: 'depotIncomplete' })),
      partialRun('depotIncomplete'),
    ],
    [
      'a failed depot with a depot-scoped reason',
      syncedLogin(completeAccount),
      depotsSynced(savedDepot, depot('second', { kind: 'failed', authRejected: false, reason: 'depotInvalid' })),
      partialRun('depotInvalid'),
    ],
    [
      'a depot whose save failed',
      syncedLogin(completeAccount),
      depotsSynced(savedDepot, undeliveredDepot('second', 'stateWriteFailed')),
      partialRun('stateWriteFailed'),
    ],
    [
      'an undelivered depot',
      syncedLogin(completeAccount),
      depotsSynced(savedDepot, undeliveredDepot('second', 'deliveryFailed')),
      partialRun('deliveryFailed'),
    ],
    ['a second depot left unread', syncedLogin(completeAccount), depotsSynced(savedDepot, unreadDepot('second')), partialRun(null)],
    [
      'an account approval challenge',
      syncedLogin(completeAccount, accountOutcome('savings', { kind: 'actionRequired', reason: 'approvalRequired' })),
      undefined,
      approval,
    ],
    [
      'a first account approval challenge',
      syncedLogin(accountOutcome('giro', { kind: 'actionRequired', reason: 'approvalRequired' })),
      undefined,
      approval,
    ],
    [
      'a depot approval challenge',
      syncedLogin(completeAccount),
      depotsSynced(depot('depot', { kind: 'actionRequired', reason: 'approvalRequired' })),
      approval,
    ],
    [
      'an approval challenge beside an auth halt and a busy depot run',
      syncedLogin(
        accountOutcome('giro', { kind: 'authHalted', reason: 'loginRejected' }),
        accountOutcome('savings', { kind: 'actionRequired', reason: 'approvalRequired' }),
      ),
      { kind: 'busy' },
      approval,
    ],
    [
      'an account auth halt with its reason',
      syncedLogin(accountOutcome('giro', { kind: 'authHalted', reason: 'loginRejected' }), unreadAccount('savings')),
      undefined,
      halted('loginRejected'),
    ],
    ['an account auth halt without reason', syncedLogin(accountOutcome('giro', { kind: 'authHalted' })), undefined, halted()],
    [
      'a depot rejected login',
      syncedLogin(completeAccount),
      depotsSynced(depot('depot', { kind: 'failed', authRejected: true, reason: 'initializationRefused' })),
      halted('initializationRefused'),
    ],
    ['a login halted before the accounts', { kind: 'authHalted' }, undefined, halted()],
    ['a login halted before the depots', syncedLogin(completeAccount), { kind: 'authHalted' }, halted()],
    [
      'an auth halt beside a recovery need and a failed depot run',
      syncedLogin(accountOutcome('giro', interrupted), accountOutcome('savings', { kind: 'authHalted', reason: 'loginReplyUnreadable' })),
      { kind: 'failed', reason: 'stateWriteFailed' },
      halted('loginReplyUnreadable'),
    ],
    ['an interrupted login before the accounts', interrupted, undefined, recovery],
    ['an interrupted login before the depots', syncedLogin(completeAccount), interrupted, recovery],
    ['an interrupted account', syncedLogin(accountOutcome('giro', interrupted)), undefined, recovery],
    [
      'a recovery need beside a busy account and a failed depot run',
      syncedLogin(accountOutcome('giro', { kind: 'busy' }), accountOutcome('savings', interrupted)),
      { kind: 'failed', reason: 'stateWriteFailed' },
      recovery,
    ],
    ['a busy login before the accounts', { kind: 'busy' }, undefined, busy],
    ['a busy login before the depots', syncedLogin(completeAccount), { kind: 'busy' }, busy],
    ['a busy account', syncedLogin(accountOutcome('giro', { kind: 'busy' })), undefined, busy],
    [
      'a busy account beside a partial account and a failed depot run',
      syncedLogin(accountOutcome('giro', { kind: 'incomplete', reason: 'lookbackExceeded' }), accountOutcome('savings', { kind: 'busy' })),
      { kind: 'failed', reason: 'stateWriteFailed' },
      busy,
    ],
    ['a login failure before the accounts', { kind: 'failed', reason: 'stateUnreadable' }, undefined, failedRun('stateUnreadable')],
    [
      'a login failure before the depots',
      syncedLogin(completeAccount),
      { kind: 'failed', reason: 'stateUnreadable' },
      failedRun('stateUnreadable'),
    ],
    ['a login transport failure', { kind: 'failed', reason: 'transportFailed' }, undefined, failedRun('transportFailed')],
    [
      'a depot login failure after a partial account',
      syncedLogin(accountOutcome('giro', { kind: 'incomplete', reason: 'lookbackExceeded' })),
      { kind: 'failed', reason: 'stateWriteFailed' },
      failedRun('stateWriteFailed'),
    ],
  ];

  test.each(rows)(
    'a sync with %s is summarized by precedence and requests approval only for actionRequired',
    (_name, accounts, depots, expected) => {
      const summary = summarizeSync(accounts, depots);
      expect(summary).toEqual(expected);
      expect(summary.approvalRequested).toBe(summary.result === 'actionRequired');
    },
  );

  test.each([
    [{ kind: 'listed', accounts: ['first'] }, completeRun],
    [{ kind: 'listed', accounts: [] }, completeRun],
    [{ kind: 'actionRequired', reason: 'approvalRequired' }, approval],
    [{ kind: 'authHalted', reason: 'loginRejected' }, halted('loginRejected')],
    [{ kind: 'authHalted' }, halted()],
    [interrupted, recovery],
    [{ kind: 'busy' }, busy],
    [{ kind: 'failed', reason: 'transportFailed' }, failedRun('transportFailed')],
  ] as const)('a listing result %p is summarized as %p', (listing, summary) => {
    expect(summarizeListing(listing as LoginListResult<unknown>)).toEqual(summary);
  });
});
