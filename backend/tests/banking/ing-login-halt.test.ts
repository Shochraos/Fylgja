import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SQL } from 'bun';
import type { FinTSTransport } from 'lib-fints';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import { fakeExtraAccounts, fakeIng, fakeIngBank, fakeNow, fakeWindow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { createIngConnection, type IngLoginProfile } from '../../src/banking/fints/ing-connection';
import type { DiagnosticEvent } from '../../src/banking/fints/ing-reader';
import { createIngReader, ingBankCode, ingCurrency } from '../../src/banking/fints/ing-reader';
import { createIngTransport, ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import { syncAccount } from '../../src/banking/sync';
import { deriveSessionKey } from '../../src/crypto/session-key';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { sqlOptions } from '../../src/storage/sql-options';
import { databaseEnv } from '../fixtures/database-env';
import { editedBank } from '../fixtures/ing-wire';
import { MemoryAccountStore } from '../fixtures/memory-account-store';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { dialogsOf, orderInSynchronizationDialog } from '../fixtures/sync-dialog';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const giro = { accountKey: fakeIng.accountKey, iban: fakeIng.iban };
const severalProfile: IngLoginProfile = {
  productId: fakeIng.productId,
  userId: fakeIng.userId,
  pin: fakeIng.pin,
  accounts: [giro, fakeExtraAccounts.listed, fakeExtraAccounts.discovered],
};
const windowFor = (accountKey: string) => ({ ...fakeWindow, accountKey });
const sends = (request: string, order: string) => new RegExp(`(?:^|')${order}:\\d+:\\d+`).test(request);
const isInit = (request: string) => sends(request, 'HKIDN') && !sends(request, 'HKSYN');

const halted = (reason: string) => ({ kind: 'failed', authRejected: true, reason }) as const;
const atLogin = (code: number) => (reply: string) => reply.replace('9800::Stopped+9010::', `${code}::Stopped+0010::`);
const atStatementLogin = (code: number) => (reply: string, request: string) =>
  isInit(request) ? reply.replace('0020::Accepted', `${code}::Refused`) : reply;

const loginAnswers: readonly (readonly [string, IngScenario, (reply: string, request: string) => string, unknown, string])[] = [
  ['9800 and 9010 at the synchronization login', 'init-rejected', (reply) => reply, halted('initializationRefused'), 'HKSYN'],
  ['9000 at the synchronization login', 'init-rejected', atLogin(9000), halted('initializationRefused'), 'HKSYN'],
  ['9050 at the synchronization login', 'init-rejected', atLogin(9050), halted('initializationRefused'), 'HKSYN'],
  ['9800 at the synchronization login', 'init-rejected', atLogin(9800), halted('initializationRefused'), 'HKSYN'],
  ['9999 at the synchronization login', 'init-rejected', atLogin(9999), halted('initializationRefused'), 'HKSYN'],
  ['9050 at the statement dialog login', 'initial', atStatementLogin(9050), halted('initializationRefused'), 'HKIDN'],
  ['the PIN refusal 9340 at the login', 'init-rejected', atLogin(9340), halted('loginRejected'), 'HKSYN'],
  ['the PIN refusal 9930 at the login', 'init-rejected', atLogin(9930), halted('loginRejected'), 'HKSYN'],
  ['the PIN refusal 9941 at the login', 'init-rejected', atLogin(9941), halted('loginRejected'), 'HKSYN'],
  ['the PIN refusal 9942 on a later order', 'rejected', (reply) => reply, halted('loginRejected'), 'HKKAZ:next'],
  [
    '9010 on a later order',
    'rejected',
    (reply) => reply.replace(/9942::[^']*/, '9010::Stopped'),
    { kind: 'incomplete', reason: 'unexpectedBankAnswer' },
    'HKKAZ:next',
  ],
  ['an approval challenge', 'challenge', (reply) => reply, { kind: 'actionRequired', reason: 'approvalRequired' }, 'HKKAZ:next'],
];

test.each(loginAnswers)(
  'after %s the read stops, halting authentication only for a refusal at login',
  async (_name, scenario, edit, expected, last) => {
    const { bank, exchange } = editedBank(scenario, edit);
    const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
    expectSafeDiagnostic(result).toEqual(expected);
    expect(bank.seen.at(-1)).toBe(last);
  },
);

test.each([
  [
    'a transport failure during the login',
    () => {
      throw new Error(privateCanary);
    },
    fakeNow,
    'transportFailed',
  ],
  ['a clock failure before the login', fakeIngBank('initial').exchange, () => new Date(Number.NaN), 'unexpectedError'],
] as const)('%s fails without halting authentication', async (_name, exchange, clock, reason) => {
  const result = await createIngReader(fakeIng, exchange as FinTSTransport, clock)(fakeWindow);
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', authRejected: false, reason });
});

test.each([
  ['rejected', { kind: 'failed', authRejected: true, reason: 'loginRejected' }, 'HKKAZ:next'],
  ['init-rejected', { kind: 'failed', authRejected: true, reason: 'initializationRefused' }, 'HKSYN'],
] as const)('after %s on the first account, later accounts get the same refusal and no request', async (scenario, refused, last) => {
  let initializations = 0;
  const bank = fakeIngBank(scenario);
  const exchange: FinTSTransport = async (url, wire) => {
    if (wire.includes("'HKIDN:")) initializations++;
    return bank.exchange(url, wire);
  };
  const connection = createIngConnection(severalProfile, exchange, fakeNow);
  const first = await connection.readAccount(giro.accountKey, fakeWindow);
  expect(first).toEqual(refused);
  expect(Object.isFrozen(first)).toBe(true);
  const requests = bank.seen.length;
  const sent = initializations;
  const later = [
    await connection.readAccount(fakeExtraAccounts.listed.accountKey, windowFor(fakeExtraAccounts.listed.accountKey)),
    await connection.readAccount(fakeExtraAccounts.discovered.accountKey, windowFor(fakeExtraAccounts.discovered.accountKey)),
    await connection.listAccounts(),
  ];
  expect(later).toEqual([refused, refused, refused]);
  expect(bank.seen.length).toBe(requests);
  expect(initializations).toBe(sent);
  expect(bank.seen.at(-1)).toBe(last);
  expect(bank.seen.filter((request) => request === 'HKSYN')).toEqual(['HKSYN']);
});

test('halts authentication on wire garbage during synchronization', async () => {
  const read = createIngReader(fakeIng, async () => privateCanary, fakeNow);
  expectSafeDiagnostic(await read(fakeWindow)).toEqual({ kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' });
});

test('halts authentication when a decodable login reply fails the envelope checks', async () => {
  const bank = fakeIngBank('initial');
  const read = createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      return reply.replace('+300+', '+299+');
    },
    fakeNow,
  );
  expectSafeDiagnostic(await read(fakeWindow)).toEqual({ kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' });
  expect(bank.seen).toEqual(['HKSYN']);
});

test.each([
  ['9010', 'initializationRefused'],
  ['9942', 'loginRejected'],
] as const)('persists auth halt for correlated %s alongside malformed feedback', async (code, reason) => {
  const store = new MemoryAccountStore(fakeWindow.accountKey);
  const bank = fakeIngBank('init-rejected');
  const read = createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      const changed = reply.replace('9800::Stopped+9010::', `BADX::Stopped+${code}::`);
      return changed.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(changed.length).padStart(12, '0')}`);
    },
    fakeNow,
  );
  const refused = await syncAccount(store, fakeWindow, read);
  const nextBank = fakeIngBank('initial');
  const next = await syncAccount(store.reopen(), fakeWindow, createIngReader(fakeIng, nextBank.exchange, fakeNow));
  expectSafeDiagnostic(refused);
  expect({ refused, nextKind: next.kind, nextExchanges: nextBank.seen.length }).toEqual({
    refused: { kind: 'authHalted', reason },
    nextKind: 'authHalted',
    nextExchanges: 0,
  });
  expectSafeDiagnostic(next).toEqual({ kind: 'authHalted' });
  expect(bank.seen).toEqual(['HKSYN']);
});

test('malformed feedback without a correlated refusal still fails closed', async () => {
  const bank = fakeIngBank('init-rejected');
  const read = createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      return reply.replace('9800::Stopped+9010::', 'BADX::Stopped+BADY::');
    },
    fakeNow,
  );
  expectSafeDiagnostic(await read(fakeWindow)).toEqual({ kind: 'failed', authRejected: false, reason: 'replyMalformed' });
  expect(bank.seen).toEqual(['HKSYN']);
});

test('a synchronization-dialog abort fails the read without halting authentication', async () => {
  const store = new MemoryAccountStore(fakeWindow.accountKey);
  const { reply: abort } = await orderInSynchronizationDialog('HKSPA');
  const failures: DiagnosticEvent[] = [];
  const abortingReader = () => {
    const bank = fakeIngBank('initial');
    let calls = 0;
    return createIngReader(
      fakeIng,
      async (url, wire) => {
        const reply = await bank.exchange(url, wire);
        return ++calls === 2 ? abort : reply;
      },
      fakeNow,
      (event) => {
        if (event.kind === 'failure') failures.push(event);
      },
    );
  };
  const aborted = await abortingReader()(fakeWindow);
  expectSafeDiagnostic(aborted).toEqual({ kind: 'failed', authRejected: false, reason: 'replyUncorrelated' });
  expect(failures).toEqual([{ kind: 'failure', reason: 'replyUncorrelated', detail: 'messageNumber' }]);
  const failed = await syncAccount(store, fakeWindow, abortingReader());
  const nextBank = fakeIngBank('initial');
  const next = await syncAccount(store.reopen(), fakeWindow, createIngReader(fakeIng, nextBank.exchange, fakeNow));
  expectSafeDiagnostic(failed).toEqual({ kind: 'failed', reason: 'replyUncorrelated' });
  expect(next.kind).toBe('complete');
  expect(dialogsOf(nextBank.seen)[0]).toEqual(['HKSYN', 'HKEND']);
});

const childScript = fileURLToPath(new URL('../fixtures/ing-process.ts', import.meta.url));
const storeKey = deriveSessionKey(testSessionPassphrase);
const account = { accountKey: fakeIng.accountKey, bankCode: ingBankCode, iban: fakeIng.iban, currency: ingCurrency };
const privateValues = [fakeIng.pin, fakeIng.userId, fakeIng.iban, privateCanary];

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

async function runIng(database: DatabaseSettings, scenario: IngScenario, invalidBodyFor?: 'HKSYN' | 'HKKAZ') {
  const bank = fakeIngBank(scenario);
  let calls = 0;
  const transport = createIngTransport(async (url, request) => {
    calls++;
    if (request.method !== 'POST' || typeof request.body !== 'string') throw new Error('Invalid fixture request');
    const reply = await bank.exchange(url, Buffer.from(request.body, 'base64').toString('latin1'));
    if (invalidBodyFor && bank.seen.at(-1) === invalidBodyFor) return new Response('Q!Q=');
    return new Response(Buffer.from(reply, 'latin1').toString('base64'));
  });
  const result = await withStore(database, (store) => syncAccount(store, fakeWindow, createIngReader(fakeIng, transport, fakeNow)));
  const outcome = {
    kind: result.kind,
    calls,
    synchronized: bank.seen.includes('HKSYN'),
    ...(result.kind === 'complete'
      ? { added: result.added, bookings: result.bookings.length }
      : 'reason' in result
        ? { reason: result.reason }
        : {}),
  };
  const text = JSON.stringify(outcome);
  for (const value of privateValues) expect(text).not.toContain(value);
  return outcome;
}

function runIngProcess(database: DatabaseSettings, scenario: IngScenario) {
  const child = Bun.spawnSync([process.execPath, '--no-env-file', childScript, scenario], {
    env: { TMPDIR: tmpdir(), FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase, ...databaseEnv(database) },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const output = child.stdout.toString();
  const errors = child.stderr.toString();
  for (const value of privateValues) {
    expect(output).not.toContain(value);
    expect(errors).not.toContain(value);
  }
  expect(child.exitCode).toBe(0);
  expect(errors).toBe('');
  return JSON.parse(output);
}

describe.skipIf(!databaseAvailable)('ING runs over a stored login', () => {
  test('keeps the overlap and stops unsafe reads across runs, and a refused login halts the next run in a fresh process', async () => {
    await withTestDatabase(async (directory) => {
      const run = (scenario: IngScenario) => runIng(directory, scenario);
      expect(await run('initial')).toMatchObject({ kind: 'complete', added: 2, bookings: 2, synchronized: true });
      const baseline = await storedState(directory);
      for (const value of privateValues) expect(baseline).not.toContain(value);
      expect(await run('missing')).toMatchObject({ kind: 'incomplete', reason: 'statementSequenceBroken', synchronized: false });
      expect(await storedState(directory)).toBe(baseline);
      expect(await run('early-close')).toMatchObject({ kind: 'incomplete', reason: 'statementEndNotCovered', synchronized: false });
      expect(await storedState(directory)).toBe(baseline);
      expect(await run('challenge')).toMatchObject({ kind: 'actionRequired', reason: 'approvalRequired', synchronized: false });
      expect(await storedState(directory)).toBe(baseline);
      expect(await run('repeat')).toMatchObject({ kind: 'complete', added: 1, bookings: 3, synchronized: false });
      expect(await run('repeat')).toMatchObject({ kind: 'complete', added: 0, bookings: 3, synchronized: false });
      const rejected = await run('rejected');
      expect(rejected).toMatchObject({ kind: 'authHalted', reason: 'loginRejected', synchronized: false });
      expect(rejected.calls).toBeGreaterThan(0);
      expect(runIngProcess(directory, 'repeat')).toEqual({ kind: 'authHalted', calls: 0, synchronized: false });
    });
  });

  test.each([
    ['login-rejected-with-zero-system-id', 'loginRejected'],
    ['init-rejected-with-zero-system-id', 'initializationRefused'],
  ] as const)('halts the next run after %s', async (scenario, reason) => {
    await withTestDatabase(async (directory) => {
      const refused = await runIng(directory, scenario);
      const next = await runIng(directory, 'initial');
      expect({ refused, next }).toEqual({
        refused: { kind: 'authHalted', reason, calls: 1, synchronized: true },
        next: { kind: 'authHalted', calls: 0, synchronized: false },
      });
    });
  });

  test.each([
    ['login-refusal-undecodable', undefined, 1],
    ['init-garbage', undefined, 3],
    ['an invalid Base64 login body', 'HKSYN', 1],
  ] as const)('halts the next run after an unreadable login reply: %s', async (name, invalidBodyFor, calls) => {
    await withTestDatabase(async (directory) => {
      const scenario = invalidBodyFor ? 'initial' : (name as IngScenario);
      const unreadable = await runIng(directory, scenario, invalidBodyFor);
      const next = await runIng(directory, 'initial');
      expect({ unreadable, next }).toEqual({
        unreadable: { kind: 'authHalted', reason: 'loginReplyUnreadable', calls, synchronized: true },
        next: { kind: 'authHalted', calls: 0, synchronized: false },
      });
    });
  });

  test.each([
    ['an undecodable statement reply', 'statement-undecodable', undefined, 'replyMalformed'],
    ['an invalid Base64 statement body', 'initial', 'HKKAZ', 'transportFailed'],
  ] as const)('%s does not halt the next run', async (_name, scenario, invalidBodyFor, reason) => {
    await withTestDatabase(async (directory) => {
      const unreadable = await runIng(directory, scenario, invalidBodyFor);
      const next = await runIng(directory, 'initial');
      expect(unreadable).toEqual({ kind: 'incomplete', reason, calls: 4, synchronized: true });
      expect(next).toMatchObject({ kind: 'complete', added: 2, synchronized: true });
      expect(next.calls).toBeGreaterThan(0);
    });
  });

  test('a custom transport error with the same prototype and properties does not halt the next run', async () => {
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
      const next = await runIng(directory, 'initial');
      expect({ result, calls, nextKind: next.kind }).toEqual({
        result: { kind: 'failed', reason: 'transportFailed' },
        calls: 1,
        nextKind: 'complete',
      });
      expect(next.calls).toBeGreaterThan(0);
    });
  });

  test('owner reset clears the unreadable-login halt and preserves the checkpoint', async () => {
    await withTestDatabase(async (directory) => {
      expect(await runIng(directory, 'initial')).toMatchObject({ kind: 'complete', added: 2, synchronized: true });
      const unreadable = await runIng(directory, 'init-garbage');
      const halted = await runIng(directory, 'repeat');
      const reset = await withStore(directory, (store) => store.resetAuth(ingBankCode));
      const next = await runIng(directory, 'repeat');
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
      const refused = await runIng(directory, 'uncorrelated-message-refusal');
      const next = await runIng(directory, 'initial');
      expect({ refused, nextKind: next.kind, nextSynchronized: next.synchronized }).toEqual({
        refused: { kind: 'failed', reason: 'replyUncorrelated', calls: 1, synchronized: true },
        nextKind: 'complete',
        nextSynchronized: true,
      });
      expect(next.calls).toBeGreaterThan(0);
    });
  });
});
