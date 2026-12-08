import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SQL } from 'bun';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import { fakeIng, fakeNow, fakeWindow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { createIngReader, ingBankCode, ingCurrency } from '../../src/banking/fints/ing-reader';
import { createIngTransport, ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import { syncAccount } from '../../src/banking/sync';
import { deriveSessionKey } from '../../src/crypto/session-key';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { sqlOptions } from '../../src/storage/sql-options';
import { databaseEnv } from '../fixtures/database-env';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const childScript = fileURLToPath(new URL('../fixtures/ing-process.ts', import.meta.url));
const storeKey = deriveSessionKey(testSessionPassphrase);
const account = { accountKey: fakeIng.accountKey, bankCode: ingBankCode, iban: fakeIng.iban, currency: ingCurrency };

async function withStore<R>(database: DatabaseSettings, run: (store: PostgresAccountStore) => Promise<R>): Promise<R> {
  const key = await storeKey;
  if (typeof key === 'string') throw new Error(key);
  const db = openDatabase(database);
  try {
    return await run(new PostgresAccountStore(db, key, account));
  } finally {
    await closeDatabase(db);
  }
}

async function storedState(database: DatabaseSettings): Promise<string> {
  const sql = new SQL(sqlOptions(database));
  try {
    const state = await sql`select l.auth_halted, encode(l.session_ciphertext, 'hex') as session, s.window_from::text,
      s.window_to::text, s.through::text from sync_state s join accounts a on a.id = s.account_id join bank_logins l on l.id = a.login_id`;
    const bookings = await sql`select id, description, bank_reference, last_seen_run::text from bookings order by id`;
    return JSON.stringify({ state, bookings });
  } finally {
    await sql.close();
  }
}

function runIng(database: DatabaseSettings, scenario: IngScenario, invalidBodyFor?: 'HKSYN' | 'HKKAZ') {
  const args = invalidBodyFor ? [scenario, invalidBodyFor] : [scenario];
  const child = Bun.spawnSync([process.execPath, '--no-env-file', childScript, ...args], {
    env: { TMPDIR: tmpdir(), FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase, ...databaseEnv(database) },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const output = child.stdout.toString();
  const errors = child.stderr.toString();
  for (const value of [fakeIng.pin, fakeIng.userId, fakeIng.iban, privateCanary]) {
    expect(output).not.toContain(value);
    expect(errors).not.toContain(value);
  }
  expect(child.exitCode).toBe(0);
  expect(errors).toBe('');
  return JSON.parse(output);
}

describe.skipIf(!databaseAvailable)('ING across processes', () => {
  test('ING adapter preserves overlap and stops unsafe reads across fresh processes', async () => {
    await withTestDatabase(async (directory) => {
      const run = (scenario: IngScenario) => runIng(directory, scenario);
      expect(run('initial')).toMatchObject({ kind: 'complete', added: 2, bookings: 2, synchronized: true });
      const baseline = await storedState(directory);
      for (const value of [fakeIng.pin, fakeIng.userId, fakeIng.iban, privateCanary]) expect(baseline).not.toContain(value);
      expect(run('missing')).toMatchObject({ kind: 'incomplete', reason: 'statementSequenceBroken', synchronized: false });
      expect(await storedState(directory)).toBe(baseline);
      expect(run('early-close')).toMatchObject({ kind: 'incomplete', reason: 'statementEndNotCovered', synchronized: false });
      expect(await storedState(directory)).toBe(baseline);
      expect(run('challenge')).toMatchObject({ kind: 'actionRequired', reason: 'approvalRequired', synchronized: false });
      expect(await storedState(directory)).toBe(baseline);
      expect(run('repeat')).toMatchObject({ kind: 'complete', added: 1, bookings: 3, synchronized: false });
      expect(run('repeat')).toMatchObject({ kind: 'complete', added: 0, bookings: 3, synchronized: false });
      const rejected = run('rejected');
      expect(rejected).toMatchObject({ kind: 'authHalted', reason: 'loginRejected', synchronized: false });
      expect(rejected.calls).toBeGreaterThan(0);
      expect(run('repeat')).toEqual({ kind: 'authHalted', calls: 0, synchronized: false });
    });
  });

  test.each([
    ['login-rejected-with-zero-system-id', 'loginRejected'],
    ['init-rejected-with-zero-system-id', 'initializationRefused'],
  ] as const)('halts across processes after %s', async (scenario, reason) => {
    await withTestDatabase(async (directory) => {
      const refused = runIng(directory, scenario);
      const next = runIng(directory, 'initial');
      expect({ refused, next }).toEqual({
        refused: { kind: 'authHalted', reason, calls: 1, synchronized: true },
        next: { kind: 'authHalted', calls: 0, synchronized: false },
      });
    });
  });

  test.each([
    ['login-refusal-undecodable', 1],
    ['init-garbage', 3],
  ] as const)('halts across processes after %s', async (scenario, calls) => {
    await withTestDatabase(async (directory) => {
      const unreadable = runIng(directory, scenario);
      const next = runIng(directory, 'initial');
      expect({ unreadable, next }).toEqual({
        unreadable: { kind: 'authHalted', reason: 'loginReplyUnreadable', calls, synchronized: true },
        next: { kind: 'authHalted', calls: 0, synchronized: false },
      });
    });
  });

  test('an undecodable statement reply does not halt the next process', async () => {
    await withTestDatabase(async (directory) => {
      const unreadable = runIng(directory, 'statement-undecodable');
      const next = runIng(directory, 'initial');
      expect(unreadable).toEqual({ kind: 'incomplete', reason: 'replyMalformed', calls: 4, synchronized: true });
      expect(next).toMatchObject({ kind: 'complete', added: 2, synchronized: true });
      expect(next.calls).toBeGreaterThan(0);
    });
  });

  test('an invalid Base64 login body halts the next process', async () => {
    await withTestDatabase(async (directory) => {
      const unreadable = runIng(directory, 'initial', 'HKSYN');
      const next = runIng(directory, 'initial');
      expect({ unreadable, next }).toEqual({
        unreadable: { kind: 'authHalted', reason: 'loginReplyUnreadable', calls: 1, synchronized: true },
        next: { kind: 'authHalted', calls: 0, synchronized: false },
      });
    });
  });

  test('a custom transport error with the same prototype and properties does not halt the next process', async () => {
    const template = await createIngTransport(async () => new Response('Q!Q='))(ingFinTsUrl, 'synthetic probe').catch(
      (error: unknown) => error,
    );
    expect(template).toBeInstanceOf(Error);
    if (!(template instanceof Error)) return;
    await withTestDatabase(async (directory) => {
      let calls = 0;
      const reader = createIngReader(
        fakeIng,
        async () => {
          calls++;
          throw Object.create(Object.getPrototypeOf(template), Object.getOwnPropertyDescriptors(template));
        },
        fakeNow,
      );
      const result = await withStore(directory, (store) => syncAccount(store, fakeWindow, reader));
      const next = runIng(directory, 'initial');
      expect({ result, calls, nextKind: next.kind }).toEqual({
        result: { kind: 'failed', reason: 'transportFailed' },
        calls: 1,
        nextKind: 'complete',
      });
      expect(next.calls).toBeGreaterThan(0);
    });
  });

  test('an invalid Base64 statement body does not halt the next process', async () => {
    await withTestDatabase(async (directory) => {
      const unreadable = runIng(directory, 'initial', 'HKKAZ');
      const next = runIng(directory, 'initial');
      expect(unreadable).toEqual({ kind: 'incomplete', reason: 'transportFailed', calls: 4, synchronized: true });
      expect(next).toMatchObject({ kind: 'complete', added: 2, synchronized: true });
      expect(next.calls).toBeGreaterThan(0);
    });
  });

  test('owner reset clears the unreadable-login halt and preserves the checkpoint', async () => {
    await withTestDatabase(async (directory) => {
      expect(runIng(directory, 'initial')).toMatchObject({ kind: 'complete', added: 2, synchronized: true });
      const unreadable = runIng(directory, 'init-garbage');
      const halted = runIng(directory, 'repeat');
      const reset = await withStore(directory, (store) => store.resetAuth(ingBankCode));
      const next = runIng(directory, 'repeat');
      expect({ unreadable, halted, reset }).toEqual({
        unreadable: { kind: 'authHalted', reason: 'loginReplyUnreadable', calls: 3, synchronized: false },
        halted: { kind: 'authHalted', calls: 0, synchronized: false },
        reset: { kind: 'reset' },
      });
      expect(next).toMatchObject({ kind: 'complete', added: 1, synchronized: true });
      expect(next.calls).toBeGreaterThan(0);
    });
  });

  test('a login refusal referring to an unsent segment does not persist an auth halt', async () => {
    await withTestDatabase(async (directory) => {
      const refused = runIng(directory, 'uncorrelated-message-refusal');
      const next = runIng(directory, 'initial');
      expect({ refused, nextKind: next.kind, nextSynchronized: next.synchronized }).toEqual({
        refused: { kind: 'failed', reason: 'replyUncorrelated', calls: 1, synchronized: true },
        nextKind: 'complete',
        nextSynchronized: true,
      });
      expect(next.calls).toBeGreaterThan(0);
    });
  });
});
