import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import type { FinTSTransport } from 'lib-fints';
import { bookingId, bookingMatchKey } from '../src/banking/booking-identity';
import type { IngScenario } from '../src/banking/fints/fake-ing-bank';
import {
  fakeExtraAccounts,
  fakeIng,
  fakeIngBank,
  fakeNow,
  fakePending,
  fakeWindow,
  foreignCurrency,
  otherBankCode,
  privateCanary,
} from '../src/banking/fints/fake-ing-bank';
import { ingBankCode, ingCurrency } from '../src/banking/fints/ing-reader';
import { createIngTransport, ingFinTsUrl } from '../src/banking/fints/ing-transport';
import { describeDiagnostic, describeTrace, type LiveCheckIo, runLiveCheck } from '../src/live-check/command';
import { setupMessages } from '../src/live-check/settings';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { PostgresAccountStore } from '../src/storage/postgres-account-store';
import { parseSessionKey } from '../src/storage/session-cipher';
import { expectNoCanaries, expectPrivateOutput } from './fixtures/canaries';
import { FakeTerminal } from './fixtures/fake-terminal';
import { createTestDatabase, databaseAvailable, type ScratchDatabase } from './fixtures/test-database';

const waitingForDatabase = 'Waiting up to 30 seconds for the database.';
const notInteractive = 'live-check read needs an interactive terminal. It never reads a login from pipes, files or CI.';
const cancelled = 'Cancelled. Nothing was sent to ING.';
const unfinishedRead = 'The read did not finish. Note the reason above.';
const savedLine = 'Saved to the database.';
const sessionUnreadableHint =
  'The saved FinTS session could not be decrypted. If the previous FINANCE_TRACKER_SESSION_KEY cannot be restored, run reset-auth, then try again.';
const sessionFormatUnknownHint =
  'The saved FinTS session was written by a newer version of this app or is damaged. Update the app; if it is already current, run reset-auth --discard-session. Nothing was changed.';
const stateUnreadableHint = 'The saved sync state could not be read. If this repeats, restore the database from your latest backup.';
const discardedLine = 'Authentication reset and the saved FinTS session discarded. The next read logs in again.';
const accountKeyMismatchHint =
  'The saved account does not match FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN.';
const readArgs = ['read', `--from=${fakeWindow.from}`, `--to=${fakeWindow.to}`];
const invalidImport = 'The file is invalid or has bookings after the saved checkpoint. Nothing was imported.';
const accountEnv = {
  FINANCE_TRACKER_ACCOUNT_KEY: fakeIng.accountKey,
  FINANCE_TRACKER_IBAN: fakeIng.iban,
  FINANCE_TRACKER_PRODUCT_ID: fakeIng.productId,
};

const sessionKey = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
const unusedDatabase = 'postgres://postgres@localhost/unused';

let scratch: string;
let database: ScratchDatabase | undefined;

interface Overrides {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly terminal?: FakeTerminal;
  readonly stdoutIsTty?: boolean;
  readonly wrap?: (exchange: FinTSTransport) => FinTSTransport;
  readonly onSleep?: () => Promise<void>;
}

async function run(scenario: IngScenario, overrides: Overrides = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const counts = { factory: 0, wire: 0 };
  const seen: string[][] = [];
  const terminal = overrides.terminal ?? new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin}\r`]);
  let slept = 0;
  const io: LiveCheckIo = {
    args: overrides.args ?? readArgs,
    env: { ...accountEnv, DATABASE_URL: database?.url ?? unusedDatabase, FINANCE_TRACKER_SESSION_KEY: sessionKey, ...overrides.env },
    cwd: scratch,
    terminal,
    stdoutIsTty: overrides.stdoutIsTty ?? true,
    out: (line) => out.push(line),
    err: (text) => err.push(text),
    exchange: () => {
      counts.factory += 1;
      const fixture = fakeIngBank(scenario);
      seen.push(fixture.seen);
      const fake = fixture.exchange;
      const bank = overrides.wrap ? overrides.wrap(fake) : fake;
      return (...parameters) => {
        counts.wire += 1;
        return bank(...parameters);
      };
    },
    clock: () => new Date(fakeNow().getTime() + slept),
    sleep: async (ms) => {
      slept += ms;
      await overrides.onSleep?.();
    },
  };
  const code = await runLiveCheck(io);
  expectNoCanaries(out.join('\n'), err.join(''));
  return { code, out, err, counts, terminal, seen: seen.flat() };
}

function validImportFile(currency = 'EUR', accountKey = fakeIng.accountKey): string {
  const booking = { bookingDate: '2026-01-06', valueDate: '2026-01-06', amountMinor: 5n, currency, entryStatus: 'booked' } as const;
  const id = bookingId(accountKey, bookingMatchKey(booking), 1);
  return JSON.stringify({
    version: 1,
    accountKey,
    balance: { amountMinor: '5', currency, observedAt: '2026-02-01T00:00:00.000Z' },
    bookings: [{ id, bookingDate: booking.bookingDate, valueDate: booking.valueDate, amountMinor: '5', currency }],
  });
}

async function writeImportFile(text: string, name = 'bookings.json'): Promise<string> {
  const path = join(scratch, name);
  await writeFile(path, text, { mode: 0o600 });
  return path;
}

async function withSql<R>(run: (sql: SQL) => Promise<R>): Promise<R> {
  if (!database) throw new Error('no test database');
  const sql = new SQL(database.url);
  try {
    return await run(sql);
  } finally {
    await sql.close();
  }
}

async function bookingCount(): Promise<number> {
  const [row]: { count: number }[] = await withSql((sql) => sql`select count(*)::int as count from bookings`);
  return row?.count ?? -1;
}

async function pendingCount(): Promise<number> {
  const [row]: { count: number }[] = await withSql((sql) => sql`select count(*)::int as count from pending_bookings`);
  return row?.count ?? -1;
}

async function checkpoints(): Promise<number> {
  const [row]: { count: number }[] = await withSql((sql) => sql`select count(*)::int as count from sync_state where through is not null`);
  return row?.count ?? -1;
}

async function withStore<R>(
  run: (store: PostgresAccountStore) => Promise<R>,
  configured: readonly { readonly accountKey: string; readonly iban: string }[] = [fakeIng],
): Promise<R> {
  const key = await parseSessionKey(sessionKey);
  if (!database || !key) throw new Error('no test database');
  const db = openDatabase(database.url);
  try {
    const accounts = configured.map(({ accountKey, iban }) => ({ accountKey, bankCode: ingBankCode, iban, currency: ingCurrency }));
    return await run(new PostgresAccountStore(db, key, accounts, ingBankCode));
  } finally {
    await closeDatabase(db);
  }
}

const terminateHolder = (sql: SQL) => sql`select pg_terminate_backend(pid, 5000) from pg_locks
  where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`;
const rejectBookings = `create function test_reject_bookings() returns trigger language plpgsql as $$
  begin raise exception 'synthetic storage failure'; end $$;
  create trigger test_reject_bookings before insert or update on bookings for each row execute function test_reject_bookings();`;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'finance-live-'));
  await chmod(scratch, 0o700);
  database = databaseAvailable ? await createTestDatabase() : undefined;
});

afterEach(async () => {
  await database?.drop();
  database = undefined;
  await rm(scratch, { recursive: true, force: true });
});

describe.skipIf(!databaseAvailable)('read', () => {
  test('reads, saves and reports counts', async () => {
    const result = await run('initial');
    expect(result.code).toBe(0);
    expect(result.out).toEqual(['ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.', savedLine]);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n']);
    expect(result.counts.factory).toBe(1);
    expect(await bookingCount()).toBe(2);
    expect(result.terminal.rawModes).toEqual([true, false, true, false]);
    expect(result.terminal.listenerCount).toBe(0);
  });

  test('reports the pending count only and replaces stored pending entries on each complete read', async () => {
    const first = await run('initial');
    expect(first.out).toEqual(['ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.', savedLine]);
    expect(await pendingCount()).toBe(1);
    const second = await run('no-pending');
    expect(second.code).toBe(0);
    expect(second.out).toEqual(['ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 0 new, 0 pending.', savedLine]);
    expect(await pendingCount()).toBe(0);
    const output = [...first.out, ...second.out].join('\n');
    for (const secret of [fakePending.description, String(fakePending.amountMinor), '5,00']) expect(output).not.toContain(secret);
  });

  test('a later overlapping read adds one', async () => {
    await run('initial');
    const result = await run('repeat');
    expect(result.code).toBe(0);
    expect(result.out).toEqual(['ing-giro-fixture: complete: 3 bookings from 2026-01-01 to 2026-01-31, 1 new, 1 pending.', savedLine]);
    expect(await bookingCount()).toBe(3);
  });

  test('stops on a challenge', async () => {
    const result = await run('challenge');
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      'ing-giro-fixture: actionRequired (approvalRequired)',
      'ING asked for approval. Nothing was submitted. Stop here.',
    ]);
    expect(await bookingCount()).toBe(0);
  });

  test('halts on a refused login and resets on request', async () => {
    const refused = await run('init-rejected');
    expect(refused.code).toBe(1);
    expect(refused.out).toEqual([
      'ing-giro-fixture: authHalted (initializationRefused)',
      'Login halted. Check your login in online banking, then run reset-auth.',
    ]);
    const halted = await run('initial');
    expect(halted.code).toBe(1);
    expect(halted.out[0]).toBe('authHalted');
    expect(halted.counts.wire).toBe(0);
    const reset = await run('initial', { args: ['reset-auth'] });
    expect(reset.code).toBe(0);
    expect(reset.out).toEqual(['Authentication reset. The next read logs in again.']);
    expect(reset.counts.factory).toBe(0);
    expect(reset.terminal.rawModes).toEqual([]);
    const again = await run('initial');
    expect(again.code).toBe(0);
  });

  test('a changed session key refuses read and import until reset-auth, which keeps the bookings', async () => {
    expect((await run('initial')).code).toBe(0);
    const env = { FINANCE_TRACKER_SESSION_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64') };
    const refused = await run('initial', { env });
    expect(refused.code).toBe(1);
    expect(refused.out).toEqual(['failed (sessionUnreadable)', unfinishedRead, sessionUnreadableHint]);
    expect(refused.counts.wire).toBe(0);
    const file = await writeImportFile(validImportFile());
    const imported = await run('initial', { env, args: ['import', `--file=${file}`] });
    expect(imported.code).toBe(1);
    expect(imported.out).toEqual([
      'failed (sessionUnreadable)',
      'The import did not finish. Note the reason above.',
      sessionUnreadableHint,
    ]);
    const reset = await run('initial', { env, args: ['reset-auth'] });
    expect(reset.code).toBe(0);
    expect(reset.out).toEqual(['Authentication reset. The next read logs in again.']);
    expect({ bookings: await bookingCount(), checkpoints: await checkpoints() }).toEqual({ bookings: 2, checkpoints: 1 });
    const again = await run('initial', { env });
    expect(again.code).toBe(0);
    expect(again.out).toEqual(['ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 0 new, 1 pending.', savedLine]);
    expect(again.counts.wire).toBeGreaterThan(0);
  });

  test('a session of an unknown format refuses read and reset-auth and leaves the ciphertext unchanged', async () => {
    expect((await run('initial')).code).toBe(0);
    await withSql((sql) => sql`update bank_logins set session_ciphertext = set_byte(session_ciphertext, 0, 2)`);
    const stored = () =>
      withSql((sql) => sql`select session_ciphertext from bank_logins`).then((rows: { session_ciphertext: Uint8Array }[]) =>
        Buffer.from(rows[0]?.session_ciphertext ?? new Uint8Array()).toString('hex'),
      );
    const before = await stored();
    const reset = await run('initial', { args: ['reset-auth'] });
    expect(reset.code).toBe(1);
    expect(reset.out).toEqual([
      'failed (sessionFormatUnknown)',
      'Authentication was not reset. Note the reason above.',
      sessionFormatUnknownHint,
    ]);
    const read = await run('initial');
    expect(read.code).toBe(1);
    expect(read.out).toEqual(['failed (sessionFormatUnknown)', unfinishedRead, sessionFormatUnknownHint]);
    expect(read.counts.wire).toBe(0);
    expect(await stored()).toBe(before);
  });

  test('reset-auth --discard-session discards a session of an unknown format and keeps the bookings', async () => {
    expect((await run('initial')).code).toBe(0);
    await withSql((sql) => sql`update bank_logins set session_ciphertext = set_byte(session_ciphertext, 0, 2)`);
    const reset = await run('initial', { args: ['reset-auth', '--discard-session'] });
    expect(reset.code).toBe(0);
    expect(reset.out).toEqual([discardedLine]);
    expect(reset.err).toEqual([]);
    expect(reset.counts).toEqual({ factory: 0, wire: 0 });
    expect(await withSql((sql) => sql`select session_ciphertext from bank_logins`)).toEqual([{ session_ciphertext: null }]);
    expect({ bookings: await bookingCount(), checkpoints: await checkpoints() }).toEqual({ bookings: 2, checkpoints: 1 });
    const again = await run('initial');
    expect(again.code).toBe(0);
    expect(again.out).toEqual(['ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 0 new, 1 pending.', savedLine]);
  });

  test('unreadable stored evidence explains stateUnreadable for read and reset-auth', async () => {
    expect((await run('initial')).code).toBe(0);
    await withSql((sql) => sql`update balance_snapshots set currency = 'eur'`);
    const result = await run('initial');
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['ing-giro-fixture: failed (stateUnreadable)', unfinishedRead, stateUnreadableHint]);
    expect(result.counts.wire).toBe(0);
    const reset = await run('initial', { args: ['reset-auth', '--discard-session'] });
    expect(reset.code).toBe(1);
    expect(reset.out).toEqual(['failed (stateUnreadable)', 'Authentication was not reset. Note the reason above.', stateUnreadableHint]);
  });

  test('reports a save the database rejects without moving the checkpoint, and the next read starts over', async () => {
    await withSql((sql) => sql.unsafe(rejectBookings));
    const result = await run('initial');
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      'ing-giro-fixture: deliveryFailed (deliveryFailed)',
      'Saving bookings failed. Nothing was saved and the checkpoint did not move.',
    ]);
    expect({ bookings: await bookingCount(), checkpoints: await checkpoints() }).toEqual({ bookings: 0, checkpoints: 0 });
    await withSql((sql) => sql.unsafe('drop trigger test_reject_bookings on bookings'));
    const next = await run('initial');
    expect(next.out).toEqual(['ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.', savedLine]);
  });

  test('reports an interrupted read as incomplete', async () => {
    const result = await run('interrupted');
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['ing-giro-fixture: incomplete (transportFailed)', unfinishedRead]);
    expect(await bookingCount()).toBe(0);
  });

  test('reports a failed login without a login in the output', async () => {
    const result = await run('initial', { terminal: new FakeTerminal([' \r', ' \r']) });
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['ing-giro-fixture: failed (invalidProfile)', unfinishedRead]);
    expect(result.counts.wire).toBe(0);
  });

  test('reports another run holding the account', async () => {
    const held = await withStore((store) => store.withAccount(fakeIng.accountKey, null, () => run('initial')));
    if ('kind' in held) throw new Error('lock not acquired');
    expect(held.code).toBe(1);
    expect(held.out).toEqual(['busy', 'Another live check is using this login.']);
    expect(held.counts.wire).toBe(0);
  });

  describe('with an interrupted previous run', () => {
    beforeEach(async () => {
      const interrupted = await withStore((store) =>
        store.withAccount(fakeIng.accountKey, fakeWindow, async () => {
          throw new Error('synthetic interruption');
        }),
      );
      expect(interrupted).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
    });

    test('a read asks for recovery', async () => {
      const result = await run('initial');
      expect(result.code).toBe(1);
      expect(result.out).toEqual(['recoveryRequired (interruptedRun)', 'A previous run was interrupted. Run recover.']);
      expect(result.counts.wire).toBe(0);
    });

    test('recover halts authentication until reset-auth', async () => {
      const recovered = await run('initial', { args: ['recover'] });
      expect(recovered.code).toBe(0);
      expect(recovered.out).toEqual(['Recovered. Authentication is halted; run reset-auth before the next read.']);
      expect(recovered.counts.factory).toBe(0);
      const halted = await run('initial');
      expect(halted.out[0]).toBe('authHalted');
      expect(halted.counts.wire).toBe(0);
    });
  });
});

describe.skipIf(!databaseAvailable)('--diagnose', () => {
  const header = /^#\d+ sent .+ \| reply .+ \| header messageNumber=ok dialog=ok reference=ok$/;
  const noExchange = 'No messages were exchanged with ING.';
  const checkingLine = 'account type=CheckingAccount typeRule=ok iban=ok currency=EUR bank=ok national=ok orders=ok';
  const exchangeLines = (lines: readonly string[]) => lines.filter((line) => !line.startsWith('account '));

  async function diagnosed(scenario: IngScenario, wrap?: (exchange: FinTSTransport) => FinTSTransport) {
    const result = await run(scenario, { args: [...readArgs, '--diagnose'], ...(wrap ? { wrap } : {}) });
    expectPrivateOutput(result.out.join('\n'), result.err.join(''));
    return result;
  }

  const failFirst =
    (failure: () => Promise<unknown>) =>
    (exchange: FinTSTransport): FinTSTransport => {
      let calls = 0;
      return async (url, wire) => {
        if (++calls === 1) throw await failure();
        return exchange(url, wire);
      };
    };

  async function unreadableBodyError(): Promise<unknown> {
    const transport = createIngTransport(async () => new Response('not base64!', { status: 200 }));
    return transport(ingFinTsUrl, 'HNHBK:1:3').then(
      () => {
        throw new Error('fixture transport accepted an unreadable body');
      },
      (error: unknown) => error,
    );
  }

  test('adds one line per exchange after a complete read', async () => {
    const result = await diagnosed('initial');
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual([
      'ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      savedLine,
    ]);
    const trace = exchangeLines(result.out.slice(2));
    expect(trace.length).toBe(result.counts.wire);
    expect(trace.length).toBeGreaterThan(0);
    for (const line of trace) expect(line).toMatch(header);
    expect(trace.map((line) => line.split(' ')[0])).toEqual(trace.map((_line, index) => `#${index + 1}`));
    expect(trace[0]).toStartWith('#1 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 ');
    expect(trace[0]).toContain('| reply HNHBK:1 HIRMG:2 ');
    expect(trace[0]).toMatch(/ HIRMG:\d+ \[\d{4}(,\d{4})*\]/);
    for (const id of ['HIPINS', 'HISALS', 'HIKAZS']) expect(trace[0]).toMatch(new RegExp(` ${id}:\\d+ `));
    expect(trace.join('\n')).not.toContain(' ?:');
    expect(result.out.some((line) => line.startsWith('failed check:'))).toBe(false);
  });

  test('names the failed check last after an uncorrelated reply', async () => {
    const result = await diagnosed('uncorrelated');
    expect(result.code).toBe(1);
    expect(result.out.slice(0, 2)).toEqual(['ing-giro-fixture: incomplete (replyUncorrelated)', unfinishedRead]);
    expect(result.out.at(-1)).toBe('failed check: orderReplyReference');
    const trace = exchangeLines(result.out.slice(2, -1));
    expect(trace.length).toBe(result.counts.wire);
    expect(trace.length).toBeGreaterThan(0);
    expect(trace.every((line) => line.startsWith('#'))).toBe(true);
  });

  test('says no message was exchanged when the account is halted', async () => {
    await run('init-rejected');
    const result = await diagnosed('initial');
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['authHalted', 'Login halted. Check your login in online banking, then run reset-auth.', noExchange]);
    expect(result.counts.wire).toBe(0);
  });

  test.each([
    ['an unreadable body', unreadableBodyError, 'unreadable body'],
    ['a failed transport', async () => new Error(fakeIng.pin), 'no usable FinTS reply'],
  ] as const)('traces %s as an exchange, not as no exchange', async (_name, failure, label) => {
    const result = await diagnosed('initial', failFirst(failure));
    expect(result.code).toBe(1);
    expect(result.counts.wire).toBe(1);
    expect(result.out).not.toContain(noExchange);
    expect(result.out.filter((line) => line.startsWith('#'))).toHaveLength(1);
    const line = result.out.at(-1);
    expect(line).toStartWith('#1 sent HNHBK:1 ');
    expect(line).toEndWith(` | reply (${label}) | header unavailable`);
  });

  test('traces an undecodable reply without header flags', async () => {
    const result = await diagnosed('init-garbage');
    expect(result.code).toBe(1);
    const line = result.out.at(-1);
    expect(line).toMatch(/^#\d+ sent HNHBK:1 .+ \| reply \(undecodable\) \| header unavailable$/);
    expect(result.out.filter((line) => line.includes('header unavailable'))).toHaveLength(1);
  });

  test.each(['initial', 'literal-message-ref'] as const)('traces the dialog-start reference message of %s as ok', async (scenario) => {
    const result = await diagnosed(scenario);
    expect(result.code).toBe(0);
    const trace = exchangeLines(result.out.slice(2));
    expect(trace.length).toBe(result.counts.wire);
    for (const line of trace) expect(line).toMatch(header);
    expect(trace[0]).toContain(' HKIDN:');
  });

  test('names messageReference after a dialog-start reply that refers to another dialog', async () => {
    const otherDialog =
      (exchange: FinTSTransport): FinTSTransport =>
      async (url, wire) => {
        const reply = await exchange(url, wire);
        if (!wire.includes('HKSYN:')) return reply;
        const changed = reply.replace(/^(HNHBK:1:3\+\d{12}\+300\+[^+']+\+\d+\+)[^:+']+:/, '$1OTHER-ID:');
        if (changed === reply) throw new Error('fixture reference not found');
        return changed.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(changed.length).padStart(12, '0')}`);
      };
    const result = await diagnosed('initial', otherDialog);
    expect(result.code).toBe(1);
    expect(result.out.slice(0, 2)).toEqual(['ing-giro-fixture: failed (replyUncorrelated)', unfinishedRead]);
    expect(result.out.slice(2)).toHaveLength(2);
    expect(result.out[2]).toMatch(/^#1 sent .+ \| reply .+ \| header messageNumber=ok dialog=ok reference=mismatch\(dialog\)$/);
    expect(result.out.at(-1)).toBe('failed check: messageReference');
    expect(result.out.join('\n')).not.toContain('OTHER-ID');
    expect(result.out.join('\n')).not.toContain('INGFAKE');
  });

  test('leaves the output unchanged without --diagnose', async () => {
    const result = await run('initial');
    expectPrivateOutput(result.out.join('\n'), result.err.join(''));
    expect(result.out).toEqual(['ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.', savedLine]);
  });

  test.each([
    ['savings-without-orders', 'account type=SavingsAccount typeRule=unsupported iban=ok currency=EUR bank=ok national=ok orders=missing'],
    ['fixed-deposit', 'account type=FixedDepositAccount typeRule=unsupported iban=ok currency=EUR bank=ok national=ok orders=ok'],
    ['foreign-currency', 'account type=CheckingAccount typeRule=ok iban=ok currency=other bank=ok national=ok orders=ok'],
    ['other-bank', 'account type=CheckingAccount typeRule=ok iban=ok currency=EUR bank=mismatch national=ok orders=ok'],
    ['type-other', 'account type=Miscellaneous typeRule=unsupported iban=ok currency=EUR bank=ok national=ok orders=ok'],
    ['type-absent-without-statements', 'account type=absent typeRule=unsupported iban=ok currency=EUR bank=ok national=ok orders=missing'],
  ] as const)('%s: traces which account check failed after the exchanges before it', async (scenario, line) => {
    const plain = await run(scenario);
    expect(plain.out).toEqual(['ing-giro-fixture: failed (accountNotSupported)', unfinishedRead]);
    const result = await diagnosed(scenario);
    expect(result.code).toBe(1);
    expect(result.counts.wire).toBe(plain.counts.wire);
    expect(result.out.slice(0, 2)).toEqual(['ing-giro-fixture: failed (accountNotSupported)', unfinishedRead]);
    expect(result.out.at(-1)).toBe(line);
    expect(
      line
        .split(' ')
        .slice(2)
        .filter((label) => !/=(ok|EUR)$/.test(label)).length,
    ).toBeGreaterThan(0);
    const trace = result.out.slice(2, -1);
    expect(trace).toHaveLength(result.counts.wire);
    for (const entry of trace) expect(entry).toMatch(header);
    expect(result.out.filter((entry) => entry.startsWith('account '))).toEqual([line]);
    expect(result.out.some((entry) => entry.startsWith('failed check:'))).toBe(false);
    const text = result.out.join('\n');
    for (const secret of [foreignCurrency, otherBankCode, '0000000042', fakeIng.iban]) expect(text).not.toContain(secret);
  });

  test('traces one account line after the synchronization dialog of a complete read', async () => {
    const result = await diagnosed('initial');
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual([
      'ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      savedLine,
    ]);
    const position = result.out.indexOf(checkingLine);
    expect(result.out[position - 1]).toStartWith('#2 sent ');
    expect(result.out[position - 1]).toContain(' HKEND:');
    expect(result.out[position + 1]).toStartWith('#3 sent ');
    expect(result.out.filter((line) => line.startsWith('account '))).toEqual([checkingLine]);
    expect(await bookingCount()).toBe(2);
  });

  test('reads a savings account and traces its type', async () => {
    const line = 'account type=SavingsAccount typeRule=ok iban=ok currency=EUR bank=ok national=ok orders=ok';
    const result = await diagnosed('savings');
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual([
      'ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      savedLine,
    ]);
    expect(result.out.filter((entry) => entry.startsWith('account '))).toEqual([line]);
    expect(result.out[result.out.indexOf(line) + 1]).toStartWith('#3 sent ');
  });

  test('reads an account whose type the bank leaves out and traces it as absent', async () => {
    const line = 'account type=absent typeRule=ok iban=ok currency=EUR bank=ok national=ok orders=ok';
    const result = await diagnosed('type-absent');
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual([
      'ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      savedLine,
    ]);
    expect(result.out.filter((entry) => entry.startsWith('account '))).toEqual([line]);
    expect(result.out[result.out.indexOf(line) + 1]).toStartWith('#3 sent ');
  });

  test.each(['initial', 'repeat'] as const)('%s: completes a portion with empty lines outside its statements', async (scenario) => {
    const result = await diagnosed(scenario);
    expect(result.out.filter((line) => line.startsWith('failed stage:') || line.startsWith('mt940 '))).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.out[0]).toStartWith('ing-giro-fixture: complete: ');
  });

  test('names the failing stage and the MT940 frame position at the end after an unexpected error', async () => {
    const plain = await run('malformed');
    expect(plain.out).toEqual(['ing-giro-fixture: incomplete (unexpectedError)', unfinishedRead]);
    const result = await diagnosed('malformed');
    expect(result.code).toBe(1);
    expect(result.counts.wire).toBe(plain.counts.wire);
    expect(result.out.slice(0, 2)).toEqual(['ing-giro-fixture: incomplete (unexpectedError)', unfinishedRead]);
    expect(result.out.slice(-2)).toEqual([
      'failed stage: statement mt940Frame',
      'mt940 statement=1 line=5 of=12 expected=opening kind=:67: previous=:28C: endings=crlf',
    ]);
    expect(result.out.filter((line) => line.startsWith('failed stage:'))).toHaveLength(1);
    expect(result.out.filter((line) => line.startsWith('mt940 '))).toHaveLength(1);
    expect(result.out.some((line) => line.startsWith('failed check:'))).toBe(false);
  });

  test('names the MT942 frame position of a damaged pending list without its text', async () => {
    const plain = await run('pending-frame');
    const result = await diagnosed('pending-frame');
    expect(result.code).toBe(1);
    expect(result.out.slice(0, 2)).toEqual(plain.out.slice(0, 2));
    expect(result.out[0]).toBe('ing-giro-fixture: incomplete (unexpectedError)');
    expect(result.out.slice(-2)).toEqual([
      'failed stage: statement mt942Frame',
      'mt942 statement=1 line=12 of=11 expected=end kind=none previous=:90C: endings=crlf',
    ]);
    expect(result.out.filter((line) => line.startsWith('mt942 '))).toHaveLength(1);
    expect(result.out.some((line) => line.startsWith('mt940 '))).toBe(false);
    const text = result.out.join('\n');
    for (const secret of [privateCanary, fakePending.description, 'Pending fixture', 'MT942', '-500', '5,00'])
      expect(text).not.toContain(secret);
    expect(plain.out.some((line) => line.startsWith('mt942 '))).toBe(false);
  });

  const editMt940 =
    (change: (reply: string) => string) =>
    (exchange: FinTSTransport): FinTSTransport =>
    async (url, wire) => {
      const reply = await exchange(url, wire);
      if (!reply.includes("'HIKAZ:") || wire.includes('PAGE?+2')) return reply;
      const changed = change(reply);
      if (changed === reply) throw new Error('Fixture statement edit did not change data');
      const shift = changed.length - reply.length;
      const resized = changed.replace(
        /'HIKAZ:([^+]+)\+@(\d+)@/,
        (_match, head: string, size: string) => `'HIKAZ:${head}+@${Number(size) + shift}@`,
      );
      return resized.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(resized.length).padStart(12, '0')}`);
    };

  test.each([
    [
      'a private value in the statement number',
      (reply: string) => reply.replace(':28C:00001/1\r\n', `:28C:00001/1 ${fakeIng.pin} ${fakeIng.iban}\r\n`),
      'mt940 statement=1 line=4 of=12 expected=sequence kind=:28C: previous=:25: endings=crlf',
    ],
    [
      'a private stray field',
      (reply: string) => reply.replace(':62M:', `:67:${fakeIng.userId} -1234,56\r\n:62M:`),
      'mt940 statement=1 line=11 of=13 expected=closing kind=:67: previous=text endings=crlf',
    ],
    [
      'a private text line after the terminator',
      (reply: string) => reply.replace(/\r\n-\r\n/, `\r\n-\r\n${fakeIng.pin}\r\n`),
      'mt940 statement=2 line=13 of=13 expected=reference kind=text previous=dash endings=crlf',
    ],
  ] as const)('prints the frame position after %s without its text', async (_name, change, line) => {
    const result = await diagnosed('initial', editMt940(change));
    expect(result.out.slice(0, 2)).toEqual(['ing-giro-fixture: incomplete (unexpectedError)', unfinishedRead]);
    expect(result.out.slice(-2)).toEqual(['failed stage: statement mt940Frame', line]);
  });

  test('keeps the MT940 text out of the stage line', async () => {
    const canaryEntry =
      (exchange: FinTSTransport): FinTSTransport =>
      async (url, wire) => {
        const reply = await exchange(url, wire);
        const changed = reply.replace('NMSCNONREF\r\n', `NMSCNONREF/${fakeIng.pin}\r\n`);
        if (changed === reply) return reply;
        const shift = changed.length - reply.length;
        const resized = changed.replace(
          /'HIKAZ:([^+]+)\+@(\d+)@/,
          (_match, head: string, size: string) => `'HIKAZ:${head}+@${Number(size) + shift}@`,
        );
        return resized.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(resized.length).padStart(12, '0')}`);
      };
    const result = await diagnosed('initial', canaryEntry);
    expect(result.out.slice(0, 2)).toEqual(['ing-giro-fixture: incomplete (unexpectedError)', unfinishedRead]);
    expect(result.out.at(-1)).toBe('failed stage: statement mt940Entry');
  });

  test('prints no stage line when a state failure replaces unexpectedError', async () => {
    const loseConnection =
      (exchange: FinTSTransport): FinTSTransport =>
      async (url, wire) => {
        const reply = await exchange(url, wire);
        if (wire.includes('PAGE?+2')) await withSql(terminateHolder);
        return reply;
      };
    const result = await diagnosed('malformed', loseConnection);
    expect(result.out.slice(0, 2)).toEqual(['failed (stateWriteFailed)', unfinishedRead]);
    expect(result.out.filter((line) => line.startsWith('#'))).toHaveLength(result.counts.wire);
    expect(result.out.some((line) => line.startsWith('failed stage:'))).toBe(false);
    expect(result.out.some((line) => line.startsWith('mt940 '))).toBe(false);
  });

  test('prints no stage line after other reasons', async () => {
    for (const scenario of ['uncorrelated', 'interrupted', 'bad-amount'] as const) {
      const result = await diagnosed(scenario);
      expect(result.out.some((line) => line.startsWith('failed stage:'))).toBe(false);
    }
  });

  test('formats a frame position as labels', () => {
    const line = describeDiagnostic({
      kind: 'mt940Frame',
      statement: 2,
      line: 7,
      lines: 40,
      expected: 'closing',
      found: 'blank',
      previous: ':86:',
      endings: 'crlf',
    });
    expect(line).toBe('mt940 statement=2 line=7 of=40 expected=closing kind=blank previous=:86: endings=crlf');
    expectPrivateOutput(line, '');
  });

  test('formats an MT942 frame position as labels', () => {
    const line = describeDiagnostic({
      kind: 'mt942Frame',
      statement: 1,
      line: 6,
      lines: 12,
      expected: 'floor',
      found: ':13D:',
      previous: ':28C:',
      endings: 'crlf',
    });
    expect(line).toBe('mt942 statement=1 line=6 of=12 expected=floor kind=:13D: previous=:28C: endings=crlf');
    expectPrivateOutput(line, '');
  });

  test('formats an unreadable frame position as unknown', () => {
    const line = describeDiagnostic({
      kind: 'mt940Frame',
      statement: 'unknown',
      line: 'unknown',
      lines: 'unknown',
      expected: 'unknown',
      found: 'unknown',
      previous: 'unknown',
      endings: 'unknown',
    });
    expect(line).toBe('mt940 statement=unknown line=unknown of=unknown expected=unknown kind=unknown previous=unknown endings=unknown');
  });

  test('formats a failing stage as labels', () => {
    const line = describeDiagnostic({ kind: 'stage', phase: 'discovery', source: 'library' });
    expect(line).toBe('failed stage: discovery library');
    expectPrivateOutput(line, '');
  });

  test('formats an account summary as labels', () => {
    const line = describeDiagnostic({
      kind: 'account',
      type: 'Miscellaneous',
      typeRule: 'unsupported',
      iban: 'mismatch',
      currency: 'absent',
      bank: 'absent',
      national: 'mismatch',
      orders: 'missing',
    });
    expect(line).toBe(
      'account type=Miscellaneous typeRule=unsupported iban=mismatch currency=absent bank=absent national=mismatch orders=missing',
    );
    expectPrivateOutput(line, '');
  });

  test('prints an account line again only when the summary changes', () => {
    const exchange = (index: number) =>
      ({
        kind: 'exchange',
        index,
        sent: [{ id: 'HNHBK', nr: 1 }],
        reply: [{ id: 'HNHBK', nr: 1 }],
        header: { messageNumber: true, dialog: true, reference: 'absent' },
      }) as const;
    const ok = {
      kind: 'account',
      type: 'CheckingAccount',
      typeRule: 'ok',
      iban: 'ok',
      currency: 'EUR',
      bank: 'ok',
      national: 'ok',
      orders: 'ok',
    } as const;
    const changed = { ...ok, iban: 'mismatch' } as const;
    const lines = describeTrace([exchange(1), ok, exchange(2), ok, ok, exchange(3), changed, changed, ok]);
    expect(lines.map((line) => line.split(' ').slice(0, 4).join(' '))).toEqual([
      '#1 sent HNHBK:1 |',
      'account type=CheckingAccount typeRule=ok iban=ok',
      '#2 sent HNHBK:1 |',
      '#3 sent HNHBK:1 |',
      'account type=CheckingAccount typeRule=ok iban=mismatch',
      'account type=CheckingAccount typeRule=ok iban=ok',
    ]);
    expect(describeTrace([])).toEqual([noExchange]);
  });

  test('formats segment numbers, references, codes and header flags', () => {
    const line = describeDiagnostic({
      kind: 'exchange',
      index: 3,
      sent: [
        { id: 'HNHBK', nr: 1 },
        { id: 'HKKAZ', nr: 4 },
      ],
      reply: [
        { id: 'HNHBK', nr: 1 },
        { id: 'HIRMG', nr: 2, codes: [10, 3920] },
        { id: 'HIRMS', nr: 3, ref: 4, codes: [20] },
        { id: 'HIKAZ', nr: null, ref: 4 },
        { id: 'HIRMS', nr: 5, codes: [] },
        { id: 'HIKAZS', nr: 6 },
      ],
      header: { messageNumber: true, dialog: false, reference: 'absent' },
    });
    expect(line).toBe(
      '#3 sent HNHBK:1 HKKAZ:4 | reply HNHBK:1 HIRMG:2 [0010,3920] HIRMS:3→4 [0020] HIKAZ:?→4 HIRMS:5 HIKAZS:6 | header messageNumber=ok dialog=mismatch reference=absent',
    );
    const failure = describeDiagnostic({ kind: 'failure', reason: 'replyUncorrelated', detail: 'dialogId' });
    expect(failure).toBe('failed check: dialogId');
    expectPrivateOutput(`${line}\n${failure}`, '');
  });

  test.each([
    ['absent', 'absent'],
    [{ messageNumber: true, dialog: true }, 'ok'],
    [{ messageNumber: false, dialog: true }, 'mismatch(messageNumber)'],
    [{ messageNumber: true, dialog: false }, 'mismatch(dialog)'],
    [{ messageNumber: false, dialog: false }, 'mismatch(messageNumber,dialog)'],
  ] as const)('formats the reference check %p as %s', (reference, text) => {
    const line = describeDiagnostic({
      kind: 'exchange',
      index: 1,
      sent: [{ id: 'HNHBK', nr: 1 }],
      reply: [{ id: 'HNHBK', nr: 1 }],
      header: { messageNumber: true, dialog: true, reference },
    });
    expect(line).toBe(`#1 sent HNHBK:1 | reply HNHBK:1 | header messageNumber=ok dialog=ok reference=${text}`);
    expectPrivateOutput(line, '');
  });

  test('marks an undecodable reply', () => {
    const line = describeDiagnostic({
      kind: 'exchange',
      index: 1,
      sent: [{ id: 'HNHBK', nr: 1 }],
      reply: [],
      header: { messageNumber: false, dialog: false, reference: { messageNumber: false, dialog: false } },
    });
    expect(line).toBe('#1 sent HNHBK:1 | reply (undecodable) | header unavailable');
    expectPrivateOutput(line, '');
  });

  test.each([
    ['unreadable', 'unreadable body'],
    ['failed', 'no usable FinTS reply'],
  ] as const)('marks a %s transport', (transport, label) => {
    const line = describeDiagnostic({
      kind: 'exchange',
      index: 2,
      sent: [{ id: 'HNHBK', nr: 1 }],
      reply: [],
      header: { messageNumber: false, dialog: false, reference: { messageNumber: false, dialog: false } },
      transport,
    });
    expect(line).toBe(`#2 sent HNHBK:1 | reply (${label}) | header unavailable`);
    expectPrivateOutput(line, '');
  });
});

describe.skipIf(!databaseAvailable)('maintenance', () => {
  test('recover on a clean database', async () => {
    const result = await run('initial', { args: ['recover'] });
    expect(result.code).toBe(0);
    expect(result.out).toEqual(['Nothing to recover.']);
    expect(result.err).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
  });

  describe('with an account row that belongs to another IBAN', () => {
    beforeEach(async () => {
      await withSql(
        (sql) => sql`with login as (
            insert into bank_logins (login_key, bank_code, updated_at) values (${ingBankCode}, ${ingBankCode}, now()) returning id
          )
          insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
          select ${fakeIng.accountKey}, ${ingBankCode}, 'DE89370400440532013000', ${ingCurrency}, now(), id from login`,
      );
    });

    test('reset-auth reports that authentication was not reset', async () => {
      const result = await run('initial', { args: ['reset-auth'] });
      expect(result.code).toBe(1);
      expect(result.out).toEqual([
        'failed (accountKeyMismatch)',
        'Authentication was not reset. Note the reason above.',
        accountKeyMismatchHint,
      ]);
      expect(result.counts).toEqual({ factory: 0, wire: 0 });
    });

    test('recover reports that recovery did not finish', async () => {
      const result = await run('initial', { args: ['recover'] });
      expect(result.code).toBe(1);
      expect(result.out).toEqual([
        'failed (accountKeyMismatch)',
        'Recovery did not finish. Note the reason above.',
        accountKeyMismatchHint,
      ]);
      expect(result.counts).toEqual({ factory: 0, wire: 0 });
    });

    test('read reports the account mismatch without contacting ING', async () => {
      const result = await run('initial');
      expect(result.code).toBe(1);
      expect(result.out).toEqual(['failed (accountKeyMismatch)', unfinishedRead, accountKeyMismatchHint]);
      expect(result.counts.wire).toBe(0);
    });
  });

  test.each(['read', 'reset-auth', 'recover', 'import'])('%s refuses an unreachable database before any prompt', async (command) => {
    const missing = new URL(database?.url ?? unusedDatabase);
    missing.pathname = '/ft_missing_database';
    const args =
      command === 'read' ? readArgs : command === 'import' ? ['import', `--file=${await writeImportFile(validImportFile())}`] : [command];
    const result = await run('initial', { args, env: { DATABASE_URL: missing.toString() } });
    expect(result.code).toBe(2);
    expect(result.err).toEqual([`${waitingForDatabase}\n`, `${setupMessages.databaseUnavailable}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(result.terminal.rawModes).toEqual([]);
    expect(result.err.join('')).not.toContain('ft_missing_database');
  });

  test('reset-auth waits for a database that appears after the first attempt', async () => {
    const late = new URL(database?.url ?? unusedDatabase);
    const name = `ft_test_late_${crypto.randomUUID().replaceAll('-', '')}`;
    late.pathname = `/${name}`;
    let created = false;
    try {
      const result = await run('initial', {
        args: ['reset-auth'],
        env: { DATABASE_URL: late.toString() },
        onSleep: async () => {
          if (created) return;
          created = true;
          await withSql((sql) => sql.unsafe(`create database ${name}`));
        },
      });
      expect(result.code).toBe(0);
      expect(result.out).toEqual(['Authentication reset. The next read logs in again.']);
      expect(result.err).toEqual([`${waitingForDatabase}\n`]);
      expect(result.counts).toEqual({ factory: 0, wire: 0 });
    } finally {
      await withSql((sql) => sql.unsafe(`drop database if exists ${name} with (force)`));
    }
  });
});

interface StoredRow {
  readonly matchKey: string;
  readonly occurrence: number;
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountMinor: string;
  readonly currency: string;
  readonly bankReference: string | null;
  readonly description: string | null;
}

describe.skipIf(!databaseAvailable)('import', () => {
  const importedLines = (added: number, kept: number) => [
    `imported: ${added} new, ${kept} already saved.`,
    'Start the next read on or before 2026-01-06.',
  ];

  async function exportBookingsFile(accountKey: string = fakeIng.accountKey): Promise<{ text: string; descriptions: string[] }> {
    const stored: StoredRow[] = await withSql(
      (sql) => sql`select match_key as "matchKey", occurrence, booking_date::text as "bookingDate", value_date::text as "valueDate",
        amount_minor::text as "amountMinor", currency, bank_reference as "bankReference", description from bookings order by booking_date, id`,
    );
    const rows = stored.map(({ matchKey, occurrence, ...row }) => ({
      id: bookingId(accountKey, matchKey, occurrence),
      ...row,
    }));
    const [snapshot]: { amountMinor: string; currency: string; observedAt: Date }[] = await withSql(
      (sql) =>
        sql`select amount_minor::text as "amountMinor", currency, observed_at as "observedAt" from balance_snapshots order by id desc limit 1`,
    );
    if (!snapshot) throw new Error('no balance');
    const bookings = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)));
    const balance = { amountMinor: snapshot.amountMinor, currency: snapshot.currency, observedAt: snapshot.observedAt.toISOString() };
    const descriptions = stored.flatMap((row) => [row.description, row.bankReference].filter((value): value is string => !!value));
    return { text: `${JSON.stringify({ version: 1, accountKey, balance, bookings }, null, 2)}\n`, descriptions };
  }

  async function freshDatabase(): Promise<void> {
    await database?.drop();
    database = await createTestDatabase();
  }

  async function importFile(text: string) {
    const path = await writeImportFile(text);
    return run('initial', { args: ['import', `--file=${path}`] });
  }

  test('imports an earlier bookings file once, and a later read of the same period finds nothing new', async () => {
    expect((await run('initial')).code).toBe(0);
    const { text, descriptions } = await exportBookingsFile();
    expect(descriptions.length).toBeGreaterThan(0);
    await freshDatabase();

    const first = await importFile(text);
    expect(first.code).toBe(0);
    expect(first.out).toEqual(importedLines(2, 0));
    expect(first.err).toEqual([]);
    expect(first.counts).toEqual({ factory: 0, wire: 0 });
    expect(first.terminal.rawModes).toEqual([]);
    for (const description of descriptions) expect(first.out.join('\n')).not.toContain(description);
    expect(await bookingCount()).toBe(2);

    const second = await importFile(text);
    expect(second.out).toEqual(importedLines(0, 2));

    const read = await run('initial');
    expect(read.code).toBe(0);
    expect(read.out).toEqual(['ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 0 new, 1 pending.', savedLine]);
    expect(await bookingCount()).toBe(2);
  });

  test('a later overlapping read after an import adds only the new booking', async () => {
    await run('initial');
    const { text } = await exportBookingsFile();
    await freshDatabase();
    await importFile(text);
    const read = await run('repeat');
    expect(read.out).toEqual(['ing-giro-fixture: complete: 3 bookings from 2026-01-01 to 2026-01-31, 1 new, 1 pending.', savedLine]);
  });

  test('refuses a file of another account', async () => {
    await run('initial');
    const { text } = await exportBookingsFile('another-account');
    await freshDatabase();
    const result = await importFile(text);
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      'refused (accountKeyMismatch)',
      'The file or the saved account does not match FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN. Nothing was imported.',
    ]);
    expect(await bookingCount()).toBe(0);
  });

  test('refuses a file whose ids do not match its bookings', async () => {
    await run('initial');
    const { text } = await exportBookingsFile();
    await freshDatabase();
    const result = await importFile(text.replace(/"amountMinor": "-1234"/, '"amountMinor": "-1235"'));
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['refused (importInvalid)', invalidImport]);
    expect(await bookingCount()).toBe(0);
  });

  test('refuses a file that disagrees with saved bookings', async () => {
    await run('initial');
    const { text, descriptions } = await exportBookingsFile();
    const [description] = descriptions;
    if (description === undefined) throw new Error('no description');
    const result = await importFile(text.replace(JSON.stringify(description), JSON.stringify(`${description} edited`)));
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      'refused (importConflict)',
      'The file disagrees with bookings already saved for this account. Nothing was imported.',
    ]);
    expect(await bookingCount()).toBe(2);
  });

  test('refuses an invalid file before opening the database', async () => {
    const missing = new URL(database?.url ?? unusedDatabase);
    missing.pathname = '/ft_missing_database';
    const path = await writeImportFile('{"version":1}');
    const result = await run('initial', { args: ['import', `--file=${path}`], env: { DATABASE_URL: missing.toString() } });
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['refused (importInvalid)', invalidImport]);
    expect(result.err).toEqual([]);
  });

  test('reports a commit the database rejects as a refusal that needs no recovery', async () => {
    await run('initial');
    const { text } = await exportBookingsFile();
    await freshDatabase();
    await withSql((sql) => sql.unsafe(rejectBookings));
    const result = await importFile(text);
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['refused (importRejected)', 'The database refused the import. Nothing was imported.']);
    expect(await bookingCount()).toBe(0);
    await withSql((sql) => sql.unsafe('drop trigger test_reject_bookings on bookings'));
    const again = await importFile(text);
    expect(again.code).toBe(0);
    expect(again.out).toEqual(importedLines(2, 0));
  });

  test('refuses a file in another currency before opening the database', async () => {
    const text = validImportFile('USD');
    const missing = new URL(database?.url ?? unusedDatabase);
    missing.pathname = '/ft_missing_database';
    const path = await writeImportFile(text);
    const result = await run('initial', { args: ['import', `--file=${path}`], env: { DATABASE_URL: missing.toString() } });
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['refused (importInvalid)', invalidImport]);
    expect(result.err).toEqual([]);
  });

  test('reports an interrupted earlier run instead of importing', async () => {
    await run('initial');
    const { text } = await exportBookingsFile();
    await freshDatabase();
    await withStore((store) =>
      store.withAccount(fakeIng.accountKey, fakeWindow, async () => {
        throw new Error('synthetic interruption');
      }),
    );
    const result = await importFile(text);
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['recoveryRequired (interruptedRun)', 'A previous run was interrupted. Run recover.']);
    expect(await bookingCount()).toBe(0);
  });
});

const authHint = 'Login halted. Check your login in online banking, then run reset-auth.';
const recoveryHint = 'A previous run was interrupted. Run recover.';
const threeAccounts = [fakeIng, fakeExtraAccounts.listed, fakeExtraAccounts.discovered];
const listEnv = (accounts: readonly { readonly accountKey: string; readonly iban: string }[]) => ({
  FINANCE_TRACKER_ACCOUNT_KEY: undefined,
  FINANCE_TRACKER_IBAN: undefined,
  FINANCE_TRACKER_ACCOUNTS: accounts.map(({ accountKey, iban }) => `${accountKey}=${iban}`).join(','),
});
const threeEnv = listEnv(threeAccounts);
const noAccountsEnv = { FINANCE_TRACKER_ACCOUNT_KEY: undefined, FINANCE_TRACKER_IBAN: undefined };
const listedLines = (giro: string, extraA: string, extraB: string) => [
  'account 1: type=CheckingAccount currency=EUR iban=listed statements=yes balance=yes depot=no supported=yes configured=no',
  `account 2: type=CheckingAccount currency=EUR iban=listed statements=yes balance=yes depot=no supported=yes configured=${giro}`,
  `account 3: type=SavingsAccount currency=EUR iban=listed statements=yes balance=yes depot=no supported=yes configured=${extraA}`,
  `account 4: type=SavingsAccount currency=EUR iban=sepa statements=yes balance=yes depot=no supported=yes configured=${extraB}`,
  'account 5: type=SecuritiesAccount currency=EUR iban=absent statements=no balance=no depot=yes supported=no configured=no',
];

const refuseFirstContinuation = (exchange: FinTSTransport): FinTSTransport => {
  let refused = false;
  return async (url, wire) => {
    const reply = await exchange(url, wire);
    if (refused || !wire.includes('PAGE?+2')) return reply;
    refused = true;
    const changed = reply.replace(/HIRMS:3:2:(\d+)\+0020::Executed'HIKAZ:[\s\S]*'HNHBS:5:1/, "HIRMS:3:2:$1+9942::Refused'HNHBS:4:1");
    if (changed === reply) throw new Error('fixture continuation not found');
    return changed.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(changed.length).padStart(12, '0')}`);
  };
};

describe.skipIf(!databaseAvailable)('several accounts', () => {
  test('reads every configured account with one login and prefixes each result', async () => {
    const result = await run('several-accounts', { env: threeEnv });
    expect(result.code).toBe(0);
    expect(result.out).toEqual([
      'ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      'ing-extra-a-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      'ing-extra-b-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      savedLine,
    ]);
    expect(result.counts.factory).toBe(1);
    expect(result.seen.filter((segment) => segment === 'HKSYN')).toHaveLength(1);
    expect(result.seen.filter((segment) => segment === 'HKSPA')).toHaveLength(1);
    expect({ bookings: await bookingCount(), checkpoints: await checkpoints() }).toEqual({ bookings: 6, checkpoints: 3 });
    const again = await run('several-accounts', { env: threeEnv });
    expect(again.code).toBe(0);
    expect(again.out).toEqual([
      'ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 0 new, 1 pending.',
      'ing-extra-a-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 0 new, 1 pending.',
      'ing-extra-b-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 0 new, 1 pending.',
      savedLine,
    ]);
    expect(again.seen).not.toContain('HKSYN');
    expect(await bookingCount()).toBe(6);
  });

  test('prints one trace for the whole run after the result lines', async () => {
    const result = await run('several-accounts', { env: threeEnv, args: [...readArgs, '--diagnose'] });
    expectPrivateOutput(result.out.join('\n'), result.err.join(''));
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 4)).toEqual([
      'ing-giro-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      'ing-extra-a-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      'ing-extra-b-fixture: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.',
      savedLine,
    ]);
    const trace = result.out.slice(4);
    const exchanges = trace.filter((line) => line.startsWith('#'));
    expect(exchanges).toHaveLength(result.counts.wire);
    expect(exchanges.map((line) => line.split(' ')[0])).toEqual(exchanges.map((_line, index) => `#${index + 1}`));
    expect(trace.every((line) => line.startsWith('#') || line.startsWith('account type='))).toBe(true);
  });

  test('halts the login after a refusal on the first account and does not read the second', async () => {
    const env = listEnv([fakeIng, fakeExtraAccounts.listed]);
    const result = await run('several-accounts', { env, wrap: refuseFirstContinuation });
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['ing-giro-fixture: authHalted (loginRejected)', authHint, 'ing-extra-a-fixture: not read']);
    expect(await withSql((sql) => sql`select auth_halted from bank_logins`)).toEqual([{ auth_halted: true }]);
    expect(await checkpoints()).toBe(0);
    const halted = await run('several-accounts', { env });
    expect(halted.code).toBe(1);
    expect(halted.out).toEqual(['authHalted', authHint]);
    expect(halted.counts.wire).toBe(0);
  });

  test('an interrupted run on any account blocks the login until recover halts it', async () => {
    const interrupted = await withStore(
      (store) =>
        store.withAccount(fakeExtraAccounts.discovered.accountKey, fakeWindow, async () => {
          throw new Error('synthetic interruption');
        }),
      threeAccounts,
    );
    expect(interrupted).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
    const read = await run('several-accounts', { env: threeEnv });
    expect(read.code).toBe(1);
    expect(read.out).toEqual(['recoveryRequired (interruptedRun)', recoveryHint]);
    expect(read.counts.wire).toBe(0);
    const listed = await run('several-accounts', { env: threeEnv, args: ['accounts'] });
    expect(listed.code).toBe(1);
    expect(listed.out).toEqual(['recoveryRequired (interruptedRun)', recoveryHint]);
    expect(listed.counts.wire).toBe(0);
    const recovered = await run('several-accounts', { env: threeEnv, args: ['recover'] });
    expect(recovered.out).toEqual(['Recovered. Authentication is halted; run reset-auth before the next read.']);
    const halted = await run('several-accounts', { env: threeEnv });
    expect(halted.out).toEqual(['authHalted', authHint]);
    expect(halted.counts.wire).toBe(0);
  });

  test('refuses a new name for an IBAN that was read under the legacy key and stores nothing twice', async () => {
    expect((await run('initial')).code).toBe(0);
    const renamed = await run('initial', { env: listEnv([{ accountKey: 'ing-main-fixture', iban: fakeIng.iban }]) });
    expect(renamed.code).toBe(1);
    expect(renamed.out).toEqual(['failed (accountKeyMismatch)', unfinishedRead, accountKeyMismatchHint]);
    expect(renamed.counts.wire).toBe(0);
    expect(await bookingCount()).toBe(2);
    expect(await withSql((sql) => sql`select account_key from accounts`)).toEqual([{ account_key: fakeIng.accountKey }]);
    expect(await withSql((sql) => sql`select count(*)::int as runs from sync_runs`)).toEqual([{ runs: 1 }]);
  });

  test('imports a file for a configured second account and refuses one for an unconfigured account', async () => {
    const env = listEnv([fakeIng, fakeExtraAccounts.listed]);
    const second = await writeImportFile(validImportFile('EUR', fakeExtraAccounts.listed.accountKey), 'second.json');
    const imported = await run('initial', { env, args: ['import', `--file=${second}`] });
    expect(imported.code).toBe(0);
    expect(imported.out).toEqual(['imported: 1 new, 0 already saved.', 'Start the next read on or before 2026-01-06.']);
    const other = await writeImportFile(validImportFile('EUR', fakeExtraAccounts.discovered.accountKey), 'other.json');
    const refusedImport = await run('initial', { env, args: ['import', `--file=${other}`] });
    expect(refusedImport.code).toBe(1);
    expect(refusedImport.out).toEqual([
      'refused (accountKeyMismatch)',
      'The file or the saved account does not match FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN. Nothing was imported.',
    ]);
    expect(await bookingCount()).toBe(1);
  });
});

describe.skipIf(!databaseAvailable)('accounts', () => {
  test('lists every account of the login with labels only and saves the session', async () => {
    const result = await run('several-accounts', { env: threeEnv, args: ['accounts'] });
    expectPrivateOutput(result.out.join('\n'), result.err.join(''));
    expect(result.code).toBe(0);
    expect(result.out).toEqual([
      ...listedLines('ing-giro-fixture', 'ing-extra-a-fixture', 'ing-extra-b-fixture'),
      'Saved the FinTS session.',
    ]);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n']);
    expect(result.seen.filter((segment) => segment === 'HKSPA')).toHaveLength(1);
    expect(await bookingCount()).toBe(0);
    const [login]: { session: boolean; halted: boolean; journal: boolean }[] = await withSql(
      (sql) =>
        sql`select session_ciphertext is not null as session, auth_halted as halted, run_started_at is not null as journal from bank_logins`,
    );
    expect(login).toEqual({ session: true, halted: false, journal: false });
    const read = await run('several-accounts', { env: threeEnv });
    expect(read.code).toBe(0);
    expect(read.seen).not.toContain('HKSYN');
  });

  test('works without configured accounts and marks every entry as not configured', async () => {
    const result = await run('several-accounts', { env: noAccountsEnv, args: ['accounts'] });
    expect(result.code).toBe(0);
    expect(result.out).toEqual([...listedLines('no', 'no', 'no'), 'Saved the FinTS session.']);
    expect(result.out.filter((line) => line.startsWith('account ')).every((line) => line.endsWith(' configured=no'))).toBe(true);
  });

  test('halts the login after a refused login, and a later read prints the auth hint', async () => {
    const refusedLogin = await run('init-rejected', { args: ['accounts'] });
    expect(refusedLogin.code).toBe(1);
    expect(refusedLogin.out).toEqual(['authHalted (initializationRefused)', authHint]);
    const [login]: { halted: boolean; journal: boolean }[] = await withSql(
      (sql) => sql`select auth_halted as halted, run_started_at is not null as journal from bank_logins`,
    );
    expect(login).toEqual({ halted: true, journal: false });
    const read = await run('initial');
    expect(read.code).toBe(1);
    expect(read.out).toEqual(['authHalted', authHint]);
    expect(read.counts.wire).toBe(0);
    const listed = await run('initial', { args: ['accounts'] });
    expect(listed.out).toEqual(['authHalted', authHint]);
    expect(listed.counts.wire).toBe(0);
  });

  test('closes the journal and keeps the halt unchanged after a failed listing', async () => {
    const failing =
      (_exchange: FinTSTransport): FinTSTransport =>
      async () => {
        throw new Error(fakeIng.pin);
      };
    const result = await run('initial', { args: ['accounts'], wrap: failing });
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['failed (transportFailed)', 'The listing did not finish. Note the reason above.']);
    expect(result.counts.wire).toBe(1);
    const [login]: { halted: boolean; journal: boolean }[] = await withSql(
      (sql) => sql`select auth_halted as halted, run_started_at is not null as journal from bank_logins`,
    );
    expect(login).toEqual({ halted: false, journal: false });
    const read = await run('initial');
    expect(read.code).toBe(0);
    expect(read.out[0]).toStartWith('ing-giro-fixture: complete: ');
  });

  test('reports another run holding the login', async () => {
    const held = await withStore((store) => store.withAccount(fakeIng.accountKey, null, () => run('initial', { args: ['accounts'] })));
    if ('kind' in held) throw new Error('lock not acquired');
    expect(held.code).toBe(1);
    expect(held.out).toEqual(['busy', 'Another live check is using this login.']);
    expect(held.counts.wire).toBe(0);
  });
});

describe('refusals', () => {
  async function refused(scenarioOverrides: Overrides, message: string) {
    const terminal = scenarioOverrides.terminal ?? new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin}\r`]);
    const result = await run('initial', { ...scenarioOverrides, terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual([`${message}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(terminal.rawModes).toEqual([]);
  }

  test.each([
    ['account key missing', { FINANCE_TRACKER_ACCOUNT_KEY: undefined }, setupMessages.accountKeyMissing],
    ['account key empty', { FINANCE_TRACKER_ACCOUNT_KEY: '' }, setupMessages.accountKeyMissing],
    ['account key invalid', { FINANCE_TRACKER_ACCOUNT_KEY: `SYNTHETIC_ACCOUNT_CANARY${'k'.repeat(256)}` }, setupMessages.accountKeyInvalid],
    ['IBAN missing', { FINANCE_TRACKER_IBAN: undefined }, setupMessages.ibanMissing],
    ['IBAN invalid', { FINANCE_TRACKER_IBAN: 'DE58500105170000000042' }, setupMessages.ibanInvalid],
    ['IBAN of another bank', { FINANCE_TRACKER_IBAN: 'DE89370400440532013000' }, setupMessages.ibanInvalid],
    ['product ID missing', { FINANCE_TRACKER_PRODUCT_ID: undefined }, setupMessages.productIdMissing],
    ['product ID invalid', { FINANCE_TRACKER_PRODUCT_ID: 'SYNTHETIC PRODUCT CANARY' }, setupMessages.productIdInvalid],
    ['DATABASE_URL missing', { DATABASE_URL: undefined }, setupMessages.databaseUrlMissing],
    ['DATABASE_URL empty', { DATABASE_URL: '' }, setupMessages.databaseUrlMissing],
    ['DATABASE_URL not a URL', { DATABASE_URL: 'SYNTHETIC_URL_CANARY' }, setupMessages.databaseUrlInvalid],
    ['DATABASE_URL another scheme', { DATABASE_URL: 'mysql://SYNTHETIC_URL_CANARY/db' }, setupMessages.databaseUrlInvalid],
    ['session key missing', { FINANCE_TRACKER_SESSION_KEY: undefined }, setupMessages.sessionKeyMissing],
    [
      'session key too short',
      { FINANCE_TRACKER_SESSION_KEY: Buffer.from('SYNTHETIC_KEY_CANARY').toString('base64') },
      setupMessages.sessionKeyInvalid,
    ],
    ['session key not base64', { FINANCE_TRACKER_SESSION_KEY: 'SYNTHETIC_KEY_CANARY!' }, setupMessages.sessionKeyInvalid],
  ] as const)('%s', async (_name, env, message) => {
    const importArgs = ['import', `--file=${await writeImportFile('{}')}`];
    for (const args of [readArgs, ['reset-auth'], ['recover'], importArgs]) {
      await refused({ args, env }, message);
    }
    const [variable, value] = Object.entries(env)[0] ?? [];
    expect(message).toContain(variable ?? 'missing');
    if (value) expect(message).not.toContain(value);
  });

  test.each([
    ['a missing file', (path: string) => `${path}-absent`],
    ['a directory', () => scratch],
  ] as const)('an import of %s', async (_name, target) => {
    const path = target(await writeImportFile('{}'));
    await refused({ args: ['import', `--file=${path}`] }, setupMessages.importFileUnreadable);
  });

  test('an oversized import file', async () => {
    const path = await writeImportFile(' '.repeat(16 * 1024 * 1024 + 1));
    await refused({ args: ['import', `--file=${path}`] }, setupMessages.importFileUnreadable);
  });

  test('an import file that is not UTF-8', async () => {
    const path = join(scratch, 'latin1.json');
    await writeFile(path, Buffer.from([0x7b, 0xff, 0x7d]));
    await refused({ args: ['import', `--file=${path}`] }, setupMessages.importFileUnreadable);
  });

  test('an import reads its file after the environment checks', async () => {
    await refused({ args: ['import', `--file=${scratch}`], env: { DATABASE_URL: undefined } }, setupMessages.databaseUrlMissing);
  });

  test('not a TTY', async () => {
    await refused({ terminal: new FakeTerminal([], false) }, notInteractive);
  });

  test('accounts without a TTY', async () => {
    await refused(
      { args: ['accounts'], terminal: new FakeTerminal([], false) },
      'live-check accounts needs an interactive terminal. It never reads a login from pipes, files or CI.',
    );
  });

  test.each([
    [
      'an invalid account list',
      {
        ...noAccountsEnv,
        FINANCE_TRACKER_ACCOUNTS: `${fakeIng.accountKey}=${fakeIng.iban},${fakeIng.accountKey}=${fakeExtraAccounts.listed.iban}`,
      },
      setupMessages.accountsInvalid,
    ],
    ['both account forms', { FINANCE_TRACKER_ACCOUNTS: `${fakeIng.accountKey}=${fakeIng.iban}` }, setupMessages.accountsConflict],
  ] as const)('%s', async (_name, env, message) => {
    const importArgs = ['import', `--file=${await writeImportFile('{}')}`];
    for (const args of [readArgs, ['accounts'], ['reset-auth'], ['recover'], importArgs]) {
      await refused({ args, env }, message);
    }
  });

  test('accounts still needs the product ID', async () => {
    await refused({ args: ['accounts'], env: { ...noAccountsEnv, FINANCE_TRACKER_PRODUCT_ID: undefined } }, setupMessages.productIdMissing);
  });

  test('stdout is not a TTY', async () => {
    await refused({ stdoutIsTty: false }, notInteractive);
  });

  test.each(['true', '', '0', 'false'])('CI is set to %p', async (value) => {
    await refused({ env: { CI: value } }, notInteractive);
  });

  test('window not closed', async () => {
    await refused({ args: ['read', '--from=2026-01-01', '--to=2026-02-01'] }, setupMessages.windowInvalid);
  });

  test('usage error', async () => {
    await refused({ args: ['read', '--mode=live'] }, setupMessages.usage);
    await refused({ args: [] }, setupMessages.usage);
  });

  test.each([
    [[...readArgs, '--dir=/tmp/data']],
    [['reset-auth', '--dir=/tmp/data']],
    [['recover', '--dir=/tmp/data']],
    [['import']],
    [['import', '--file=']],
  ] as const)('the retired or incomplete arguments %p', async (args) => {
    await refused({ args }, setupMessages.usage);
  });

  test('Ctrl-C at the PIN', async () => {
    const terminal = new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin.slice(0, 4)}\x03`]);
    const result = await run('initial', { terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n', `${cancelled}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(terminal.rawModes).toEqual([true, false, true, false]);
    expect(terminal.listenerCount).toBe(0);
  });

  test('Ctrl-C at the PIN on accounts', async () => {
    const terminal = new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin.slice(0, 4)}\x03`]);
    const result = await run('initial', { terminal, args: ['accounts'] });
    expect(result.code).toBe(2);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n', `${cancelled}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(terminal.listenerCount).toBe(0);
  });

  test('Ctrl-C after an escape at the PIN', async () => {
    const terminal = new FakeTerminal([`${fakeIng.userId}\r`, 'pin\x1b\x03', '\r']);
    const result = await run('initial', { terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n', `${cancelled}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(terminal.listenerCount).toBe(0);
  });

  test('Ctrl-D at the username', async () => {
    const terminal = new FakeTerminal(['\x04']);
    const result = await run('initial', { terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual(['ING username: ', '\n', `${cancelled}\n`]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
  });

  test('a terminal that fails during setup is treated as a cancel', async () => {
    const terminal = new FakeTerminal([]);
    terminal.setRawMode = () => {
      throw new Error(`setup failed for ${fakeIng.pin}`);
    };
    const result = await run('initial', { terminal });
    expect(result.code).toBe(2);
    expect(result.err.at(-1)).toBe(`${cancelled}\n`);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(terminal.listenerCount).toBe(0);
  });
});
