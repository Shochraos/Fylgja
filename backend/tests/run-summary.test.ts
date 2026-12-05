import { expect, test } from 'bun:test';
import type { DepotOutcome, DepotSyncResult } from '../src/banking/depot-sync';
import type { LoginListResult } from '../src/banking/login-listing';
import type { AccountOutcome, LoginSyncResult } from '../src/banking/login-sync';
import { type RunSummary, summarizeListing, summarizeSync } from '../src/banking/run-summary';
import type { SyncResult } from '../src/banking/sync';

const balance = { kind: 'booked', amountMinor: 0n, currency: 'EUR', observedAt: '2026-03-15T08:00:00.000Z' } as const;
const completeResult: SyncResult = { kind: 'complete', added: 0, bookings: [], newBookings: [], balance, pending: [] };
const statement = { statementDate: '2026-03-14', holdings: [] };

function account(accountKey: string, result: AccountOutcome['result']): AccountOutcome {
  return result.kind === 'notRead' ? { accountKey, result } : { accountKey, result };
}

function depot(depotKey: string, result: DepotOutcome['result']): DepotOutcome {
  switch (result.kind) {
    case 'saved':
      return { depotKey, result };
    case 'deliveryFailed':
      return { depotKey, result };
    case 'notRead':
      return { depotKey, result };
    default:
      return { depotKey, result };
  }
}

const synced = (...accounts: AccountOutcome[]): LoginSyncResult => ({ kind: 'synced', accounts });
const depotsSynced = (...depots: DepotOutcome[]): DepotSyncResult => ({ kind: 'synced', depots });

const completeAccount = account('giro', completeResult);
const savedDepot = depot('depot', { kind: 'saved', statement });

const complete: RunSummary = { result: 'complete', reason: null, approvalRequested: false };
const partial = (reason: RunSummary['reason']): RunSummary => ({ result: 'partial', reason, approvalRequested: false });

test('a run whose accounts and depots all completed is complete', () => {
  expect(summarizeSync(synced(completeAccount, account('savings', completeResult)), depotsSynced(savedDepot))).toEqual(complete);
  expect(summarizeSync(synced(completeAccount), undefined)).toEqual(complete);
  expect(summarizeSync(synced(), undefined)).toEqual(complete);
});

test('account outcomes that end an item without completing it make the run partial with that reason', () => {
  const cases: readonly [SyncResult, RunSummary['reason']][] = [
    [{ kind: 'incomplete', reason: 'windowSkipsCheckpoint' }, 'windowSkipsCheckpoint'],
    [{ kind: 'failed', reason: 'transportFailed' }, 'transportFailed'],
    [{ kind: 'ambiguous', reason: 'committedBookingMissing' }, 'committedBookingMissing'],
    [{ kind: 'deliveryFailed', reason: 'deliveryFailed' }, 'deliveryFailed'],
  ];
  for (const [result, reason] of cases) {
    expect(summarizeSync(synced(completeAccount, account('savings', result)), undefined)).toEqual(partial(reason));
  }
});

test('an account that was not read makes the run partial with the reason of the item that stopped the run', () => {
  const stopped = synced(account('giro', { kind: 'failed', reason: 'transportFailed' }), account('savings', { kind: 'notRead' }));
  expect(summarizeSync(stopped, undefined)).toEqual(partial('transportFailed'));
});

test('an account that was not read without an earlier reason makes the run partial without reason', () => {
  expect(summarizeSync(synced(completeAccount, account('savings', { kind: 'notRead' })), undefined)).toEqual(partial(null));
  expect(summarizeSync(synced(completeAccount), depotsSynced(depot('depot', { kind: 'notRead' })))).toEqual(partial(null));
});

test('the partial reason is the first non-complete item across accounts then depots', () => {
  const accounts = synced(completeAccount, account('savings', { kind: 'incomplete', reason: 'lookbackExceeded' }));
  const depots = depotsSynced(depot('depot', { kind: 'incomplete', reason: 'depotIncomplete' }));
  expect(summarizeSync(accounts, depots)).toEqual(partial('lookbackExceeded'));
  expect(summarizeSync(synced(completeAccount), depots)).toEqual(partial('depotIncomplete'));
});

test('depot outcomes that end an item without saving it make the run partial with that reason', () => {
  const cases: readonly [DepotOutcome['result'], RunSummary['reason']][] = [
    [{ kind: 'incomplete', reason: 'depotIncomplete' }, 'depotIncomplete'],
    [{ kind: 'failed', authRejected: false, reason: 'depotInvalid' }, 'depotInvalid'],
    [{ kind: 'failed', authRejected: false, reason: 'transportFailed' }, 'transportFailed'],
    [{ kind: 'deliveryFailed', reason: 'stateWriteFailed' }, 'stateWriteFailed'],
    [{ kind: 'notRead' }, null],
  ];
  for (const [result, reason] of cases) {
    expect(summarizeSync(synced(completeAccount), depotsSynced(savedDepot, depot('second', result)))).toEqual(partial(reason));
  }
});

test('an account approval challenge makes the run actionRequired and requests approval', () => {
  const accounts = synced(completeAccount, account('savings', { kind: 'actionRequired', reason: 'approvalRequired' }));
  expect(summarizeSync(accounts, undefined)).toEqual({ result: 'actionRequired', reason: 'approvalRequired', approvalRequested: true });
});

test('a depot approval challenge makes the run actionRequired and requests approval', () => {
  const depots = depotsSynced(depot('depot', { kind: 'actionRequired', reason: 'approvalRequired' }));
  expect(summarizeSync(synced(completeAccount), depots)).toEqual({
    result: 'actionRequired',
    reason: 'approvalRequired',
    approvalRequested: true,
  });
});

test('actionRequired outranks every other outcome', () => {
  const accounts = synced(
    account('giro', { kind: 'authHalted', reason: 'loginRejected' }),
    account('savings', { kind: 'actionRequired', reason: 'approvalRequired' }),
  );
  expect(summarizeSync(accounts, { kind: 'busy' })).toEqual({
    result: 'actionRequired',
    reason: 'approvalRequired',
    approvalRequested: true,
  });
});

test('an account auth halt makes the run authHalted with its reason', () => {
  const accounts = synced(account('giro', { kind: 'authHalted', reason: 'loginRejected' }), account('savings', { kind: 'notRead' }));
  expect(summarizeSync(accounts, undefined)).toEqual({ result: 'authHalted', reason: 'loginRejected', approvalRequested: false });
  expect(summarizeSync(synced(account('giro', { kind: 'authHalted' })), undefined)).toEqual({
    result: 'authHalted',
    reason: null,
    approvalRequested: false,
  });
});

test('a depot rejected login makes the run authHalted with its reason', () => {
  const depots = depotsSynced(depot('depot', { kind: 'failed', authRejected: true, reason: 'initializationRefused' }));
  expect(summarizeSync(synced(completeAccount), depots)).toEqual({
    result: 'authHalted',
    reason: 'initializationRefused',
    approvalRequested: false,
  });
});

test('a halted login before reading makes the run authHalted without reason', () => {
  const halted: RunSummary = { result: 'authHalted', reason: null, approvalRequested: false };
  expect(summarizeSync({ kind: 'authHalted' }, undefined)).toEqual(halted);
  expect(summarizeSync(synced(completeAccount), { kind: 'authHalted' })).toEqual(halted);
});

test('authHalted outranks recoveryRequired, busy, failed and partial', () => {
  const accounts = synced(
    account('giro', { kind: 'recoveryRequired', reason: 'interruptedRun' }),
    account('savings', { kind: 'authHalted', reason: 'loginReplyUnreadable' }),
  );
  expect(summarizeSync(accounts, { kind: 'failed', reason: 'stateWriteFailed' })).toEqual({
    result: 'authHalted',
    reason: 'loginReplyUnreadable',
    approvalRequested: false,
  });
});

test('an interrupted run makes the run recoveryRequired with its reason', () => {
  const recovery: RunSummary = { result: 'recoveryRequired', reason: 'interruptedRun', approvalRequested: false };
  expect(summarizeSync({ kind: 'recoveryRequired', reason: 'interruptedRun' }, undefined)).toEqual(recovery);
  expect(summarizeSync(synced(completeAccount), { kind: 'recoveryRequired', reason: 'interruptedRun' })).toEqual(recovery);
  expect(summarizeSync(synced(account('giro', { kind: 'recoveryRequired', reason: 'interruptedRun' })), undefined)).toEqual(recovery);
});

test('recoveryRequired outranks busy and failed', () => {
  const accounts = synced(account('giro', { kind: 'busy' }), account('savings', { kind: 'recoveryRequired', reason: 'interruptedRun' }));
  expect(summarizeSync(accounts, { kind: 'failed', reason: 'stateWriteFailed' })).toEqual({
    result: 'recoveryRequired',
    reason: 'interruptedRun',
    approvalRequested: false,
  });
});

test('a busy login or account makes the run busy without reason', () => {
  const busy: RunSummary = { result: 'busy', reason: null, approvalRequested: false };
  expect(summarizeSync({ kind: 'busy' }, undefined)).toEqual(busy);
  expect(summarizeSync(synced(completeAccount), { kind: 'busy' })).toEqual(busy);
  expect(summarizeSync(synced(account('giro', { kind: 'busy' })), undefined)).toEqual(busy);
});

test('busy outranks a login failure and partial items', () => {
  const accounts = synced(account('giro', { kind: 'incomplete', reason: 'lookbackExceeded' }), account('savings', { kind: 'busy' }));
  expect(summarizeSync(accounts, { kind: 'failed', reason: 'stateWriteFailed' })).toEqual({
    result: 'busy',
    reason: null,
    approvalRequested: false,
  });
});

test('a login-level failure makes the run failed with its reason', () => {
  const failed: RunSummary = { result: 'failed', reason: 'stateUnreadable', approvalRequested: false };
  expect(summarizeSync({ kind: 'failed', reason: 'stateUnreadable' }, undefined)).toEqual(failed);
  expect(summarizeSync(synced(completeAccount), { kind: 'failed', reason: 'stateUnreadable' })).toEqual(failed);
});

test('a login-level failure outranks partial items', () => {
  const accounts = synced(account('giro', { kind: 'incomplete', reason: 'lookbackExceeded' }));
  expect(summarizeSync(accounts, { kind: 'failed', reason: 'stateWriteFailed' })).toEqual({
    result: 'failed',
    reason: 'stateWriteFailed',
    approvalRequested: false,
  });
});

test('approval is requested exactly when the run result is actionRequired', () => {
  const runs: readonly [LoginSyncResult, DepotSyncResult | undefined][] = [
    [synced(completeAccount), undefined],
    [synced(account('giro', { kind: 'actionRequired', reason: 'approvalRequired' })), undefined],
    [synced(completeAccount), depotsSynced(depot('depot', { kind: 'actionRequired', reason: 'approvalRequired' }))],
    [{ kind: 'authHalted' }, undefined],
    [{ kind: 'busy' }, undefined],
    [{ kind: 'failed', reason: 'transportFailed' }, undefined],
    [synced(account('giro', { kind: 'notRead' })), undefined],
  ];
  for (const [accounts, depots] of runs) {
    const summary = summarizeSync(accounts, depots);
    expect(summary.approvalRequested).toBe(summary.result === 'actionRequired');
  }
});

test('a listing summarizes every listing result', () => {
  const cases: readonly [LoginListResult<unknown>, RunSummary][] = [
    [{ kind: 'listed', accounts: ['first'] }, complete],
    [{ kind: 'listed', accounts: [] }, complete],
    [
      { kind: 'actionRequired', reason: 'approvalRequired' },
      { result: 'actionRequired', reason: 'approvalRequired', approvalRequested: true },
    ],
    [
      { kind: 'authHalted', reason: 'loginRejected' },
      { result: 'authHalted', reason: 'loginRejected', approvalRequested: false },
    ],
    [{ kind: 'authHalted' }, { result: 'authHalted', reason: null, approvalRequested: false }],
    [
      { kind: 'recoveryRequired', reason: 'interruptedRun' },
      { result: 'recoveryRequired', reason: 'interruptedRun', approvalRequested: false },
    ],
    [{ kind: 'busy' }, { result: 'busy', reason: null, approvalRequested: false }],
    [
      { kind: 'failed', reason: 'transportFailed' },
      { result: 'failed', reason: 'transportFailed', approvalRequested: false },
    ],
  ];
  for (const [listing, summary] of cases) {
    expect(summarizeListing(listing)).toEqual(summary);
  }
});
