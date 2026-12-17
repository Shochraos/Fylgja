import { SQL } from 'bun';
import type { BankStore } from '../../src/banking/account-store';
import type { StoreAccount } from '../../src/banking/account-store-checks';
import type { ClosingBalance, PendingEntry } from '../../src/banking/fints/types';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { sqlOptions } from '../../src/storage/sql-options';
import { emptyBankData, MemoryAccountStore } from './memory-account-store';
import { account, newKey, secondAccount } from './postgres-store';
import { databaseAvailable, withTestDatabase } from './test-database';

export const contractLogin = '50010517';
export const otherLogin = '12030000';
export const contractAccounts = [account, secondAccount] as const;
export const otherLoginAccount = {
  accountKey: 'store-test-other-login',
  bankCode: otherLogin,
  iban: 'DE02120300000000202051',
  currency: 'EUR',
};

export interface StoredAccount {
  readonly bookings: number;
  readonly balances: number;
  readonly through: string | null;
  readonly pending: readonly PendingEntry[];
  readonly closings: readonly ClosingBalance[];
}

export interface StoredBookingRow {
  readonly amountMinor: bigint;
  readonly valueDate: string;
  readonly description: string | null;
  readonly counterparty: string | null;
  readonly firstSeenRun: number;
  readonly lastSeenRun: number;
}

export interface LoginRow {
  readonly authHalted: boolean;
  readonly sealed: boolean;
  readonly journalOpen: boolean;
}

export interface StoreHarness {
  open(
    accounts?: readonly StoreAccount[],
    options?: { readonly sessionKey?: 'first' | 'second'; readonly loginBankCode?: string },
  ): BankStore;
  runs(accountKey: string): Promise<(string | null)[]>;
  stored(accountKey: string): Promise<StoredAccount>;
  booking(id: string): Promise<StoredBookingRow | undefined>;
  loginRow(loginKey?: string): Promise<LoginRow | undefined>;
  rawLogin(): Promise<unknown>;
  keys(): Promise<{ readonly logins: readonly string[]; readonly accounts: readonly string[] }>;
  loseCommit(store: BankStore): Promise<void>;
  loseLogin(store: BankStore): Promise<void>;
}

export type WithHarness = (run: (harness: StoreHarness) => Promise<void>) => Promise<void>;

const sessionKeys = { first: 'memory-session-key', second: 'second-session-key' } as const;

function memoryPending(pending: readonly PendingEntry[]): PendingEntry[] {
  return pending.map((entry) => ({ ...entry }));
}

const withMemory: WithHarness = async (run) => {
  const bank = emptyBankData();
  const account = (accountKey: string) => {
    const found = bank.accounts.get(accountKey);
    if (!found) throw new Error('memory account missing');
    return found;
  };
  await run({
    open: (accounts = contractAccounts, options = {}) =>
      new MemoryAccountStore([...accounts], bank, sessionKeys[options.sessionKey ?? 'first'], options.loginBankCode),
    runs: async (accountKey) => (bank.accounts.get(accountKey)?.runs ?? []).map((entry) => entry.result),
    stored: async (accountKey) => {
      const found = account(accountKey);
      return {
        bookings: found.bookings.size,
        balances: found.balances.length,
        through: found.checkpoint?.through ?? null,
        pending: memoryPending(found.pending),
        closings: found.closingBalances.map((closing) => ({ ...closing })),
      };
    },
    booking: async (id) => {
      for (const found of bank.accounts.values()) {
        const row = found.bookings.get(id);
        if (row)
          return {
            amountMinor: row.amountMinor,
            valueDate: row.valueDate,
            description: row.description ?? null,
            counterparty: row.counterparty ?? null,
            firstSeenRun: row.firstSeenRun,
            lastSeenRun: row.lastSeenRun,
          };
      }
      return undefined;
    },
    loginRow: async (loginKey = contractLogin) => {
      const login = bank.logins.get(loginKey);
      return login && { authHalted: login.authHalted, sealed: login.session !== null, journalOpen: login.journalOpen };
    },
    rawLogin: async () => {
      const login = bank.logins.get(contractLogin);
      return (
        login && { authHalted: login.authHalted, session: login.session, sessionKey: login.sessionKey, journalOpen: login.journalOpen }
      );
    },
    keys: async () => ({ logins: [...bank.logins.keys()].sort(), accounts: [...bank.accounts.keys()].sort() }),
    loseCommit: async (store) => (store as MemoryAccountStore).failNextCommit('lost'),
    loseLogin: async (store) => (store as MemoryAccountStore).failNextLoginProbe(),
  });
};

async function terminateLockHolders(database: { readonly name: string }, sql: SQL): Promise<void> {
  await sql`select pg_terminate_backend(pid, 5000) from pg_locks
    where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = ${database.name})`;
}

const withPostgres: WithHarness = async (run) => {
  await withTestDatabase(async (database) => {
    const keys = { first: await newKey(), second: await newKey() };
    const db: Database = openDatabase(database);
    const sql = new SQL(sqlOptions(database));
    try {
      await run({
        open: (accounts = contractAccounts, options = {}) =>
          new PostgresAccountStore(
            db,
            keys[options.sessionKey ?? 'first'],
            accounts,
            options.loginBankCode === undefined ? undefined : { loginKey: options.loginBankCode, bankCode: options.loginBankCode },
          ),
        runs: async (accountKey) => {
          const rows: { result: string | null }[] = await sql`
            select r.result from sync_runs r join accounts a on a.id = r.account_id where a.account_key = ${accountKey} order by r.id`;
          return rows.map((row) => row.result);
        },
        stored: async (accountKey) => {
          const [counts]: { bookings: number; balances: number; through: string | null }[] = await sql`
            select (select count(*)::int from bookings b where b.account_id = a.id) as bookings,
              (select count(*)::int from balance_snapshots s where s.account_id = a.id) as balances,
              (select s.through::text from sync_state s where s.account_id = a.id) as through
            from accounts a where a.account_key = ${accountKey}`;
          const pending: {
            booking_date: string | null;
            value_date: string | null;
            amount: string;
            currency: string;
            description: string | null;
            bank_reference: string | null;
          }[] = await sql`
            select p.booking_date::text, p.value_date::text, p.amount_minor::text as amount, p.currency, p.description, p.bank_reference
            from pending_bookings p join accounts a on a.id = p.account_id where a.account_key = ${accountKey} order by p.position`;
          const closings: { day: string; amount: string; currency: string }[] = await sql`
            select c.day::text, c.amount_minor::text as amount, c.currency
            from closing_balances c join accounts a on a.id = c.account_id where a.account_key = ${accountKey} order by c.id`;
          return {
            bookings: counts?.bookings ?? 0,
            balances: counts?.balances ?? 0,
            through: counts?.through ?? null,
            pending: pending.map((row) => ({
              amountMinor: BigInt(row.amount),
              currency: row.currency,
              ...(row.booking_date === null ? {} : { bookingDate: row.booking_date }),
              ...(row.value_date === null ? {} : { valueDate: row.value_date }),
              ...(row.bank_reference === null ? {} : { bankReference: row.bank_reference }),
              ...(row.description === null ? {} : { description: row.description }),
            })),
            closings: closings.map((row) => ({ day: row.day, amountMinor: BigInt(row.amount), currency: row.currency })),
          };
        },
        booking: async (id) => {
          const [row]: {
            amount: string;
            value_date: string;
            description: string | null;
            counterparty: string | null;
            first: number;
            last: number;
          }[] = await sql`
            select b.amount_minor::text as amount, b.value_date::text, b.description, b.counterparty,
              (select count(*)::int from sync_runs r where r.account_id = b.account_id and r.id <= b.first_seen_run) as first,
              (select count(*)::int from sync_runs r where r.account_id = b.account_id and r.id <= b.last_seen_run) as last
            from bookings b where b.id = ${id}`;
          return (
            row && {
              amountMinor: BigInt(row.amount),
              valueDate: row.value_date,
              description: row.description,
              counterparty: row.counterparty,
              firstSeenRun: row.first,
              lastSeenRun: row.last,
            }
          );
        },
        loginRow: async (loginKey = contractLogin) => {
          const [row]: { auth_halted: boolean; sealed: boolean; journal: boolean }[] = await sql`
            select auth_halted, session_ciphertext is not null as sealed, run_started_at is not null as journal
            from bank_logins where login_key = ${loginKey}`;
          return row && { authHalted: row.auth_halted, sealed: row.sealed, journalOpen: row.journal };
        },
        rawLogin: () =>
          sql`select auth_halted, encode(session_ciphertext, 'hex') as session, run_started_at from bank_logins where login_key = ${contractLogin}`,
        keys: async () => {
          const logins: { key: string }[] = await sql`select login_key as key from bank_logins order by login_key`;
          const accounts: { key: string }[] = await sql`select account_key as key from accounts order by account_key`;
          return { logins: logins.map((row) => row.key), accounts: accounts.map((row) => row.key) };
        },
        loseCommit: () => terminateLockHolders(database, sql),
        loseLogin: () => terminateLockHolders(database, sql),
      });
    } finally {
      await sql.close();
      await closeDatabase(db);
    }
  });
};

export const storeHarnesses = [
  ['memory store', withMemory, false],
  ['postgres store', withPostgres, !databaseAvailable],
] as const;
