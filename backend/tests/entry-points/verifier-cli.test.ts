import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { type CheckSlot, checkOrder, reportLines } from '../../scripts/verify-fints';
import { fakeDepot, fakeExtraAccounts, fakeIng, fakePending, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { serverMessages } from '../../src/http/server-messages';
import { databaseEnv } from '../fixtures/database-env';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { configuredTestDatabaseServer, databaseAvailable, testDatabaseServer, withTestDatabase } from '../fixtures/test-database';

const command = fileURLToPath(new URL('../../scripts/verify-fints.ts', import.meta.url));

function verify(args: string[], env: Record<string, string> = {}) {
  return Bun.spawnSync([process.execPath, '--no-env-file', command, ...args], {
    env: {
      TMPDIR: tmpdir(),
      PATH: process.env.PATH ?? '',
      ...(configuredTestDatabaseServer ? databaseEnv(configuredTestDatabaseServer) : {}),
      ...env,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

describe.skipIf(!databaseAvailable)('with a database', () => {
  test.each([
    ['default', []],
    ['explicit synthetic', ['--mode=synthetic']],
  ] as const)('%s mode displays exactly the ING fixture run against PostgreSQL', (_mode, args) => {
    const { exitCode, stdout, stderr } = verify([...args]);
    expect(exitCode).toBe(0);
    expect(stderr.toString()).toBe('');
    const output = stdout.toString();
    const sensitives = [
      fakeIng.pin,
      fakeIng.iban,
      fakeIng.userId,
      privateCanary,
      fakeExtraAccounts.listed.iban,
      fakeExtraAccounts.discovered.iban,
      fakeExtraAccounts.depot.iban,
      fakePending.description,
      String(fakePending.amountMinor),
      '5,00',
      fakeDepot.depotNumber,
      'DE0005190003',
      'DE0001102580',
      '519000',
      'BAYERISCHE',
      'BUNDESREP',
      '447500',
      '1432500',
      '89.5',
      '98.5',
      '81.25',
    ];
    for (const sensitive of sensitives) expect(output.includes(sensitive)).toBe(false);
    expect(output.trimEnd().split('\n')).toEqual([
      'Synthetic FinTS verification (no bank connection)',
      'Booking date | Value date | Signed minor units | Currency',
      '2026-01-06 | 2026-01-07 | -1234 | EUR',
      '2026-01-06 | 2026-01-07 | -1234 | EUR',
      '2026-01-29 | 2026-01-30 | 1 | EUR',
      'Booked balance: 8000 minor units (EUR)',
      'PASS  Both initial purchases retained',
      'PASS  delivery: deliveryFailed (deliveryFailed), checkpoint and bookings unchanged',
      'PASS  Overlapping read adds one booking',
      'PASS  Replaying the same period adds none',
      'PASS  Delivered bookings stored once by ID',
      'PASS  Closing balance stored with each complete read',
      'PASS  Confirmed empty period',
      'PASS  challenge: actionRequired (approvalRequired), checkpoint unchanged',
      'PASS  interrupted: incomplete (transportFailed), checkpoint unchanged',
      'PASS  malformed: incomplete (statementUnreadable), checkpoint unchanged',
      'PASS  rejected login: authHalted (initializationRefused), blocks the next read',
      'PASS  Several accounts read with one login',
      'PASS  Pending entries stored and replaced: 1 stored; pending-sum: incomplete (pendingIncomplete), bookings, checkpoint and pending entries unchanged; no-pending: 0 stored',
      'PASS  Depot holdings stored: 1 snapshot with 2 holdings; depot-total: incomplete (depotIncomplete), no snapshot added',
      'PASS  Bank login synced through the API: 5 listed entries, 1 tracked account, 2 bookings; scheduled pass: 1 started, 0 skipped; Done: web sign-in ok',
    ]);
  });

  test('uses the DATABASE_* settings instead of starting its own cluster and ignores leftover client variables', async () => {
    const leftovers = {
      DATABASE_URL: 'postgres://old:old@127.0.0.1:1/old?sslmode=require&max=1&options=-c%20search_path%3Dft_missing',
      PGOPTIONS: '-c search_path=ft_missing',
    };
    const { exitCode, stdout } = verify([], { ...databaseEnv(testDatabaseServer()), ...leftovers, PATH: '' });
    expect(exitCode).toBe(0);
    expect(stdout.toString()).toContain('PASS  delivery: deliveryFailed (deliveryFailed), checkpoint and bookings unchanged');
  });

  test('fresh processes resume the fixture session with stdin closed', async () => {
    await withTestDatabase(async (database) => {
      for (const [scenario, expectedAdded] of [
        ['initial', 2],
        ['repeat', 1],
        ['repeat', 0],
      ] as const) {
        const script = `
        import { syncAccount } from './src/banking/sync';
        import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from './src/banking/fints/fake-ing-bank';
        import { createIngReader, ingBankCode, ingCurrency } from './src/banking/fints/ing-reader';
        import { closeDatabase, openDatabase } from './src/storage/database';
        import { readDatabaseSettings } from './src/storage/database-settings';
        import { PostgresAccountStore } from './src/storage/postgres-account-store';
        import { deriveSessionKey } from './src/crypto/session-key';
        const settings = readDatabaseSettings(process.env);
        if (typeof settings === 'string') process.exit(1);
        const db = openDatabase(settings);
        const key = await deriveSessionKey(process.env.FINANCE_TRACKER_SESSION_KEY);
        if (typeof key === 'string') process.exit(1);
        const store = new PostgresAccountStore(db, key, { accountKey: fakeIng.accountKey, bankCode: ingBankCode, iban: fakeIng.iban, currency: ingCurrency });
        const reader = createIngReader(fakeIng, fakeIngBank('${scenario}').exchange, fakeNow);
        const result = await syncAccount(store, fakeWindow, reader);
        await closeDatabase(db);
        if (result.kind !== 'complete') process.exit(1);
        console.log(result.added);
      `;
        const child = Bun.spawnSync([process.execPath, '--no-env-file', '--eval', script], {
          cwd: fileURLToPath(new URL('../../', import.meta.url)),
          env: { ...databaseEnv(database), FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(child.exitCode).toBe(0);
        expect(child.stderr.toString()).toBe('');
        expect(child.stdout.toString().trim()).toBe(String(expectedAdded));
      }
    });
  });
});

test.each([
  ['live-init', ['--mode=live-init']],
  ['live-repeat', ['--mode=live-repeat']],
  ['positional', ['synthetic-private-argument']],
  ['empty', ['']],
  ['space-separated mode', ['--mode', 'synthetic']],
  ['extra argument', ['--mode=synthetic', 'synthetic-private-argument']],
  ['duplicate mode', ['--mode=synthetic', '--mode=synthetic']],
] as const)('refuses unsupported arguments before reading state: %s', (_name, args) => {
  const { exitCode, stdout, stderr } = verify([...args]);
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe('Usage: bun run verify:fints [--mode=synthetic]. Live access is not enabled.\n');
});
test.each([
  ['DATABASE_PORT', { DATABASE_PORT: '0' }, serverMessages.databasePortInvalid],
  ['DATABASE_HOST', { DATABASE_HOST: 'db\nhost' }, serverMessages.databaseSettingInvalid],
] as const)('refuses an invalid %s with a fixed message and exit 2', (_name, env, message) => {
  const password = 'SYNTHETIC_DATABASE_PASSWORD_CANARY';
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, '--no-env-file', command], {
    env: { TMPDIR: tmpdir(), PATH: '', DATABASE_PASSWORD: password, ...env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe(`${message}\n`);
  expect(stderr.toString()).not.toContain(password);
});

test.each([
  ['nothing', {}],
  ['only a leftover DATABASE_URL', { DATABASE_URL: 'postgres://postgres:old@127.0.0.1:1/postgres' }],
] as const)('fails without diagnostics given %s and no PostgreSQL tools', (_name, env) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, '--no-env-file', command], {
    env: { TMPDIR: tmpdir(), PATH: '', ...env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(exitCode).toBe(1);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe('Synthetic verification failed. No banking diagnostics were printed.\n');
});

describe('report', () => {
  const allPassed = (): [CheckSlot, [string, boolean]][] => checkOrder.map((slot) => [slot, [`label ${slot}`, true]]);

  test('lists the checks in a fixed order whatever order they were collected in', () => {
    const forward = reportLines(new Map(allPassed()));
    const backward = reportLines(new Map(allPassed().reverse()));
    expect(backward).toEqual(forward);
    expect(forward).toEqual(['Synthetic FinTS verification (no bank connection)', ...checkOrder.map((slot) => `PASS  label ${slot}`)]);
  });

  test('prints every check when the run stops early, marking the ones that did not run', () => {
    const lines = reportLines(new Map([['initial', ['Both initial purchases retained: incomplete (transportFailed)', false]]]));
    expect(lines).toEqual([
      'Synthetic FinTS verification (no bank connection)',
      'FAIL  Both initial purchases retained: incomplete (transportFailed)',
      'FAIL  delivery: not run',
      'FAIL  Overlapping read adds one booking: not run',
      'FAIL  Replaying the same period adds none: not run',
      'FAIL  Delivered bookings stored once by ID: not run',
      'FAIL  Closing balance stored with each complete read: not run',
      'FAIL  Confirmed empty period: not run',
      'FAIL  challenge: not run',
      'FAIL  interrupted: not run',
      'FAIL  malformed: not run',
      'FAIL  rejected login: not run',
      'FAIL  Several accounts read with one login: not run',
      'FAIL  Pending entries stored and replaced: not run',
      'FAIL  Depot holdings stored: not run',
      'FAIL  Bank login synced through the API: not run',
    ]);
  });
});
