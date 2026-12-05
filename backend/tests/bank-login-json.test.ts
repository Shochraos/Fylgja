import { expect, test } from 'bun:test';
import { loginResponse } from '../src/http/bank-login-schemas';
import { bankLoginJson } from '../src/read-api/bank-login-json';
import type { LastRun, LoginState } from '../src/storage/postgres-bank-logins';

const startedAt = new Date('2026-02-01T12:00:00.000Z');
const finishedAt = new Date('2026-02-01T12:01:00.000Z');

const unfinished: LastRun = { kind: 'sync', startedAt, finishedAt: null, result: null, reason: null };

function state(overrides: Partial<LoginState> = {}): LoginState {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    bankCode: '50010517',
    label: 'Giro',
    credentials: 'stored',
    authHalted: false,
    approvalNeededSince: null,
    webSignInConfirmedAt: null,
    interrupted: false,
    lastRun: null,
    accounts: [],
    depots: [],
    ...overrides,
  };
}

test('a login without runs shows the ING bank and no run', () => {
  const json = bankLoginJson(state(), undefined);
  expect(json).toEqual({
    id: '00000000-0000-4000-8000-000000000001',
    bank: 'ing',
    label: 'Giro',
    credentials: 'stored',
    authHalted: false,
    approvalNeededSince: null,
    interrupted: false,
    run: null,
    lastRun: null,
    accounts: [],
    depots: [],
  });
  expect(loginResponse.parse(json)).toEqual(json);
});

test('timestamps are ISO strings and tracked items keep only their public fields', () => {
  const account = {
    id: 'a1',
    displayName: 'Giro',
    iban: 'DE57500105170000000042',
    kind: 'checking',
    through: '2026-01-31',
    lastResult: 'complete',
    lastReason: null,
  };
  const depot = { id: 'd1', displayName: 'Depot', depotNumber: '0000000045', through: null, lastResult: null, lastReason: null };
  const json = bankLoginJson(
    state({
      approvalNeededSince: startedAt,
      lastRun: { kind: 'listing', startedAt, finishedAt, result: 'partial', reason: 'transportFailed' },
      accounts: [{ ...account, extra: 'hidden' } as typeof account],
      depots: [{ ...depot, extra: 'hidden' } as typeof depot],
    }),
    undefined,
  );
  expect(json).toMatchObject({
    approvalNeededSince: '2026-02-01T12:00:00.000Z',
    lastRun: {
      kind: 'listing',
      startedAt: '2026-02-01T12:00:00.000Z',
      finishedAt: '2026-02-01T12:01:00.000Z',
      result: 'partial',
      reason: 'transportFailed',
    },
    accounts: [account],
    depots: [depot],
  });
  expect(loginResponse.parse(json)).toEqual(json);
});

test('an unfinished last run that is not running is shown as is and not as running', () => {
  const json = bankLoginJson(state({ lastRun: unfinished, interrupted: true }), undefined);
  expect(json).toMatchObject({
    run: null,
    interrupted: true,
    lastRun: { kind: 'sync', startedAt: '2026-02-01T12:00:00.000Z', finishedAt: null, result: null, reason: null },
  });
});

test('a running run shows the kind and start time the runner keeps, whatever the last run says', () => {
  const running = { kind: 'listing', startedAt: finishedAt } as const;
  const expected = { kind: 'listing', startedAt: '2026-02-01T12:01:00.000Z' } as const;
  expect(bankLoginJson(state(), running).run).toEqual(expected);
  expect(bankLoginJson(state({ lastRun: unfinished }), running).run).toEqual(expected);
  expect(bankLoginJson(state({ lastRun: { ...unfinished, finishedAt, result: 'complete' } }), running).run).toEqual(expected);
  expect(loginResponse.parse(bankLoginJson(state(), running))).toMatchObject({ run: expected });
});

test('a run of this server is not shown as interrupted, although its journal is open', () => {
  const running = { kind: 'sync', startedAt: finishedAt } as const;
  expect(bankLoginJson(state({ lastRun: unfinished, interrupted: true }), running).interrupted).toBe(false);
  expect(bankLoginJson(state({ lastRun: unfinished, interrupted: true }), undefined).interrupted).toBe(true);
  expect(bankLoginJson(state({ interrupted: false }), running).interrupted).toBe(false);
});

test('a stored result or account kind outside the closed sets is shown as null', () => {
  const account = {
    id: 'a1',
    displayName: 'Giro',
    iban: 'DE57500105170000000042',
    kind: 'loan',
    through: null,
    lastResult: null,
    lastReason: null,
  };
  const json = bankLoginJson(state({ lastRun: { ...unfinished, finishedAt, result: 'exploded' }, accounts: [account] }), undefined);
  expect(json.lastRun?.result).toBeNull();
  expect(json.accounts[0]?.kind).toBeNull();
  expect(loginResponse.parse(json)).toEqual(json);
});
