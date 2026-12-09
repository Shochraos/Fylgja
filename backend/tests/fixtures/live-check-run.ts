import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SQL } from 'bun';
import type { FinTSTransport } from 'lib-fints';
import { bookingId, bookingMatchKey } from '../../src/banking/booking-identity';
import { fakeDepot, fakeIng, fakeIngBank, fakeNow, fakePending } from '../../src/banking/fints/fake-ing-bank';
import { ingBankCode, ingCurrency } from '../../src/banking/fints/ing-reader';
import { defaultAppConfig } from '../../src/config/app-config';
import { serializeConfigDocument } from '../../src/config/config-document';
import { deriveSessionKey } from '../../src/crypto/session-key';
import { type LiveCheckIo, runLiveCheck } from '../../src/live-check/command';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { expectPrivateOutput } from './canaries';
import { databaseEnv } from './database-env';
import { FakeTerminal } from './fake-terminal';
import { withClient } from './postgres-store';
import { testSessionPassphrase } from './session-passphrase';
import { createTestDatabase, databaseAvailable, type ScratchDatabase } from './test-database';
import { unusedDatabase } from './unused-database';

export type LiveScenario = Parameters<typeof fakeIngBank>[0];
export type Env = Readonly<Record<string, string | undefined>>;

export const productCanary = 'SYNTHETIC PRODUCT CANARY';
export const savedLine = 'Saved to the database.';
export const unfinishedRead = 'The read did not finish. Note the reason above.';
export const unfinishedDepot = 'The depot read did not finish. Note the reason above.';
export const authHint = 'Login halted. Check your login in online banking, then run reset-auth.';
export const recoveryHint = 'A previous run was interrupted. Run recover.';
export const cancelled = 'Cancelled. Nothing was sent to ING.';
export const promptLines = ['ING username: ', '\n', 'ING PIN: ', '\n'];
export const readArgs = ['read', '--from=2026-01-01', '--to=2026-01-31'];
export const accountEnv: Env = { FINANCE_TRACKER_ACCOUNT_KEY: fakeIng.accountKey, FINANCE_TRACKER_IBAN: fakeIng.iban };
export const noAccountsEnv: Env = { FINANCE_TRACKER_ACCOUNT_KEY: undefined, FINANCE_TRACKER_IBAN: undefined };
export const depotEnv: Env = { FINANCE_TRACKER_DEPOTS: `${fakeDepot.depotKey}=${fakeDepot.depotNumber}` };

const depotSecrets = [
  fakeDepot.depotNumber,
  'DE0005190003',
  'DE0001102580',
  '519000',
  '110258',
  'BAYERISCHE',
  'BUNDESREP',
  '447500',
  '985000',
  '1432500',
  '89,5',
  '89.5',
  '98,5',
  '98.5',
  '81,25',
  '81.25',
];

export function listEnv(accounts: readonly { readonly accountKey: string; readonly iban: string }[]): Env {
  return { ...noAccountsEnv, FINANCE_TRACKER_ACCOUNTS: accounts.map(({ accountKey, iban }) => `${accountKey}=${iban}`).join(',') };
}

export function rejectInserts(table: string): string {
  return `create function test_reject_${table}() returns trigger language plpgsql as $$
  begin raise exception 'synthetic storage failure'; end $$;
  create trigger test_reject_${table} before insert or update on ${table} for each row execute function test_reject_${table}();`;
}

export function importFileText(accountKey: string = fakeIng.accountKey, currency = 'EUR', day = '2026-01-06'): string {
  const booking = { bookingDate: day, valueDate: day, amountMinor: 5n, currency, entryStatus: 'booked' } as const;
  const id = bookingId(accountKey, bookingMatchKey(booking), 1);
  return JSON.stringify({
    version: 1,
    accountKey,
    balance: { amountMinor: '5', currency, observedAt: '2026-02-01T00:00:00.000Z' },
    bookings: [{ id, bookingDate: booking.bookingDate, valueDate: booking.valueDate, amountMinor: '5', currency }],
  });
}

export interface RunOptions {
  readonly args?: readonly string[];
  readonly env?: Env;
  readonly terminal?: FakeTerminal;
  readonly stdoutIsTty?: boolean;
  readonly wrap?: (exchange: FinTSTransport) => FinTSTransport;
  readonly onSleep?: () => Promise<void>;
  readonly now?: Date;
}

export interface LiveRun {
  readonly code: number;
  readonly out: readonly string[];
  readonly err: readonly string[];
  readonly counts: { factory: number; wire: number };
  readonly sleeps: readonly number[];
  readonly terminal: FakeTerminal;
  readonly seen: readonly string[];
}

export function loginTerminal(): FakeTerminal {
  return new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin}\r`]);
}

type DatabaseMode = 'perTest' | 'perFile' | 'none';

export function useLiveCheck(mode: DatabaseMode) {
  const state: {
    scratch: string;
    configPath: string;
    scratchDatabase: ScratchDatabase | undefined;
    config: { bytes: Uint8Array; mtime: number } | undefined;
    configChanged: boolean;
  } = { scratch: '', configPath: '', scratchDatabase: undefined, config: undefined, configChanged: false };
  const withDatabase = mode !== 'none' && databaseAvailable;

  if (mode === 'perFile') {
    beforeAll(async () => {
      if (withDatabase) state.scratchDatabase = await createTestDatabase();
    });
    afterAll(async () => {
      await state.scratchDatabase?.drop();
      state.scratchDatabase = undefined;
    });
  }

  beforeEach(async () => {
    state.scratch = await mkdtemp(join(tmpdir(), 'finance-live-'));
    await chmod(state.scratch, 0o700);
    state.configPath = join(state.scratch, 'config.yaml');
    await writeFile(state.configPath, serializeConfigDocument({ ...defaultAppConfig, productId: fakeIng.productId }));
    state.config = { bytes: await readFile(state.configPath), mtime: (await stat(state.configPath)).mtimeMs };
    state.configChanged = false;
    if (mode === 'perTest' && withDatabase) state.scratchDatabase = await createTestDatabase();
  });

  afterEach(async () => {
    try {
      if (!state.configChanged && state.config) {
        const now: { bytes: Uint8Array; mtime: number } = {
          bytes: await readFile(state.configPath),
          mtime: (await stat(state.configPath)).mtimeMs,
        };
        expect(now).toEqual(state.config);
      }
    } finally {
      if (mode === 'perTest') {
        await state.scratchDatabase?.drop();
        state.scratchDatabase = undefined;
      }
      await rm(state.scratch, { recursive: true, force: true });
    }
  });

  const database = (): DatabaseSettings => state.scratchDatabase?.database ?? unusedDatabase;

  const withSql = <R>(use: (sql: SQL) => Promise<R>): Promise<R> => {
    if (!state.scratchDatabase) throw new Error('no test database');
    return withClient(state.scratchDatabase.database, use);
  };

  async function run(scenario: LiveScenario, options: RunOptions = {}): Promise<LiveRun> {
    const out: string[] = [];
    const err: string[] = [];
    const counts = { factory: 0, wire: 0 };
    const sleeps: number[] = [];
    const seen: string[][] = [];
    const terminal = options.terminal ?? loginTerminal();
    let slept = 0;
    const start = (options.now ?? fakeNow()).getTime();
    const args = options.args ?? readArgs;
    const io: LiveCheckIo = {
      args,
      env: {
        ...accountEnv,
        FINANCE_TRACKER_CONFIG_FILE: state.configPath,
        FINANCE_TRACKER_PRODUCT_ID: productCanary,
        ...databaseEnv(database()),
        FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
        ...options.env,
      },
      cwd: state.scratch,
      terminal,
      stdoutIsTty: options.stdoutIsTty ?? true,
      out: (line) => out.push(line),
      err: (text) => {
        err.push(text);
        terminal.events.push(`write:${text}`);
      },
      exchange: () => {
        counts.factory += 1;
        const fixture = fakeIngBank(scenario);
        seen.push(fixture.seen);
        const bank = options.wrap ? options.wrap(fixture.exchange) : fixture.exchange;
        return (...parameters) => {
          counts.wire += 1;
          return bank(...parameters);
        };
      },
      clock: () => new Date(start + slept),
      sleep: async (ms) => {
        sleeps.push(ms);
        slept += ms;
        await options.onSleep?.();
      },
    };
    const code = await runLiveCheck(io);
    const text = `${out.join('\n')}\n${err.join('')}`;
    expectPrivateOutput(out.join('\n'), err.join(''));
    for (const secret of [productCanary, fakePending.description]) expect(text).not.toContain(secret);
    if (args[0] === 'depot') for (const secret of depotSecrets) expect(text).not.toContain(secret);
    return { code, out, err, counts, sleeps, terminal, seen: seen.flat() };
  }

  async function count(table: string, where = 'true'): Promise<number> {
    const [row]: { count: number }[] = await withSql((sql) => sql.unsafe(`select count(*)::int as count from ${table} where ${where}`));
    return row?.count ?? -1;
  }

  async function withStore<R>(
    use: (store: PostgresAccountStore) => Promise<R>,
    configured: readonly { readonly accountKey: string; readonly iban: string }[] = [fakeIng],
  ): Promise<R> {
    const key = await deriveSessionKey(testSessionPassphrase);
    if (typeof key === 'string') throw new Error('no session key');
    const db = openDatabase(database());
    try {
      const accounts = configured.map(({ accountKey, iban }) => ({ accountKey, bankCode: ingBankCode, iban, currency: ingCurrency }));
      return await use(new PostgresAccountStore(db, key, accounts, { loginKey: ingBankCode, bankCode: ingBankCode }));
    } finally {
      await closeDatabase(db);
    }
  }

  async function interruptRun(
    accountKey: string = fakeIng.accountKey,
    configured: readonly { accountKey: string; iban: string }[] = [fakeIng],
  ) {
    const interrupted = await withStore(
      (store) =>
        store.withAccount(accountKey, { from: '2026-01-01', to: '2026-01-31' }, async () => {
          throw new Error('synthetic interruption');
        }),
      configured,
    );
    expect(interrupted).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  }

  return {
    get scratch() {
      return state.scratch;
    },
    get configPath() {
      return state.configPath;
    },
    database,
    async freshDatabase(): Promise<void> {
      await state.scratchDatabase?.drop();
      state.scratchDatabase = await createTestDatabase();
    },
    async replaceConfig(content: string | 'directory' | 'absent'): Promise<void> {
      state.configChanged = true;
      await rm(state.configPath, { recursive: true, force: true });
      if (content === 'directory') await mkdir(state.configPath);
      else if (content !== 'absent') await writeFile(state.configPath, content);
    },
    async writeFile(text: string | Buffer, name = 'bookings.json'): Promise<string> {
      const path = join(state.scratch, name);
      await writeFile(path, text, { mode: 0o600 });
      return path;
    },
    withSql,
    run,
    count,
    withStore,
    interruptRun,
  };
}
