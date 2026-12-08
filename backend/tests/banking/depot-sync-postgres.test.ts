import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { StoreAccount } from '../../src/banking/account-store-checks';
import type { StoreDepot } from '../../src/banking/depot-store';
import { type DepotOutcome, type DepotReader, syncDepots } from '../../src/banking/depot-sync';
import { fakeDepotStatement } from '../../src/banking/fints/fake-ing-bank';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { PostgresDepotStore } from '../../src/storage/postgres-depot-store';
import { account, counts, loginKey, newKey, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const lockBound = 20_000;
const session = 'fixture-depot-session';
const depotKeys = ['postgres-first-depot', 'postgres-second-depot'] as const;
const configured: readonly StoreDepot[] = depotKeys.map((depotKey, index) => ({
  depotKey,
  bankCode: loginKey,
  depotNumber: `000000004${index + 1}`,
}));
const saved: readonly DepotOutcome[] = depotKeys.map((depotKey) => ({
  depotKey,
  result: { kind: 'saved', statement: fakeDepotStatement },
}));
const noBankData = { bookings: 0, snapshots: 0, states: 0, runs: 0, open: 0 };

interface Run {
  readonly db: Database;
  readonly sql: SQL;
  readonly sync: () => ReturnType<typeof syncDepots>;
  readonly journal: boolean[];
}

async function journalOpen(sql: SQL): Promise<boolean> {
  const rows: { open: boolean }[] = await sql`select run_started_at is not null as open from bank_logins where login_key = ${loginKey}`;
  return rows.length === 1 && rows[0]?.open === true;
}

function scriptedReader(sql: SQL, journal: boolean[]): DepotReader {
  return {
    readDepot: async () => {
      journal.push(await journalOpen(sql));
      return { kind: 'complete', statement: fakeDepotStatement, session };
    },
    session: () => session,
  };
}

async function withDepotRun(accounts: readonly StoreAccount[], run: (context: Run) => Promise<void>): Promise<void> {
  const key = await newKey();
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, async (sql) => {
        const journal: boolean[] = [];
        const logins = new PostgresAccountStore(db, key, accounts, { loginKey, bankCode: loginKey });
        const depots = new PostgresDepotStore(db, loginKey, configured);
        const sync = () => syncDepots(logins, depots, loginKey, depotKeys, scriptedReader(sql, journal));
        await run({ db, sql, sync, journal });
      });
    } finally {
      await closeDatabase(db);
    }
  });
}

async function depotCounts(sql: SQL) {
  const [row]: { depots: number; statements: number; holdings: number; pending: number }[] = await sql`
    select (select count(*)::int from depots) as depots,
      (select count(*)::int from depot_statements) as statements,
      (select count(*)::int from depot_holdings) as holdings,
      (select count(*)::int from pending_bookings) as pending`;
  return row;
}

async function loginRow(sql: SQL) {
  const [row]: { auth_halted: boolean; sealed: boolean; journal: boolean }[] = await sql`
    select auth_halted, session_ciphertext is not null as sealed, run_started_at is not null as journal
    from bank_logins where login_key = ${loginKey}`;
  return row;
}

describe.skipIf(!databaseAvailable)('syncDepots against PostgreSQL', () => {
  test.each([
    ['no accounts', []],
    ['one account', [account]],
  ] as const)(
    'saves both depots under the login with %s, keeps the journal open only while reading and runs again',
    async (_name, accounts) => {
      await withDepotRun(accounts, async ({ sql, sync, journal }) => {
        expect(await sync()).toEqual({ kind: 'synced', depots: saved });
        expect(journal).toEqual([true, true]);
        expect(await loginRow(sql)).toEqual({ auth_halted: false, sealed: true, journal: false });
        expect(await depotCounts(sql)).toEqual({ depots: 2, statements: 2, holdings: 4, pending: 0 });
        expect(await counts(sql)).toEqual(noBankData);
        expect(await sync()).toEqual({ kind: 'synced', depots: saved });
        expect(journal).toEqual([true, true, true, true]);
        expect(await loginRow(sql)).toEqual({ auth_halted: false, sealed: true, journal: false });
        expect(await depotCounts(sql)).toEqual({ depots: 2, statements: 4, holdings: 8, pending: 0 });
        expect(await counts(sql)).toEqual(noBankData);
      });
    },
    lockBound,
  );

  test(
    'a journal that cannot open ends the run before any read, and the next run reads',
    async () => {
      await withDepotRun([], async ({ sql, sync, journal }) => {
        await sql.unsafe(`create function refuse_journal() returns trigger language plpgsql as $$
          begin raise exception 'journal refused'; end $$`);
        await sql.unsafe(`create trigger refuse_journal before update on bank_logins for each row
          when (old.run_started_at is null and new.run_started_at is not null) execute function refuse_journal()`);
        expect(await sync()).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
        expect(journal).toEqual([]);
        expect(await loginRow(sql)).toEqual({ auth_halted: false, sealed: false, journal: false });
        expect(await depotCounts(sql)).toEqual({ depots: 0, statements: 0, holdings: 0, pending: 0 });
        await sql.unsafe('drop trigger refuse_journal on bank_logins');
        expect(await sync()).toEqual({ kind: 'synced', depots: saved });
        expect(journal).toEqual([true, true]);
      });
    },
    lockBound,
  );
});
