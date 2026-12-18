import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { AccountTransaction, Delivery } from '../../src/banking/account-store';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import type { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { loadLoginStores } from '../../src/sync-jobs/login-stores';
import { listedAccount, listedLogin, loginOf, member, settled, trackedId, withBankHarness } from '../fixtures/bank-login-api';
import {
  accountKey,
  booking,
  committedState,
  counts,
  delivery,
  evidence,
  first,
  loginKey,
  newKey,
  window,
  withClient,
  withStore,
} from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const asImport = { kind: 'import' } as const;
const closing = { day: window.to, amountMinor: 1n, currency: 'EUR' };

function dayBefore(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

function manyBookings(count: number) {
  return Array.from({ length: count }, (_, index) =>
    booking({ bookingDate: `2026-01-${String((index % 31) + 1).padStart(2, '0')}`, amountMinor: -BigInt(index + 1), occurrence: 1 }),
  );
}

async function loginInterrupted(store: PostgresAccountStore): Promise<unknown> {
  return store.withLogin(loginKey, async (tx) => tx.interrupted);
}

async function runRows(sql: SQL) {
  return sql`select kind, result, added, finished_at is not null as finished from sync_runs order by id`;
}

function crashing(database: DatabaseSettings) {
  return async () => {
    await withClient(
      database,
      (sql) => sql`select pg_terminate_backend(pid, 5000) from (select distinct pid from pg_locks
        where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())) held`,
    );
    return 'survived';
  };
}

describe.skipIf(!databaseAvailable)('import runs in the account store', () => {
  test('an import of 4,000 bookings commits in one run of kind import that finished complete', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const rows = manyBookings(4000);
        const imported = await store.withAccount(
          accountKey,
          window,
          async (tx) => {
            await tx.commit(committedState(rows), { ...delivery(rows), closingBalance: closing });
            return 'imported';
          },
          asImport,
        );
        expect(imported).toBe('imported');
        await withClient(database, async (sql) => {
          expect(await runRows(sql)).toEqual([{ kind: 'import', result: 'complete', added: 4000, finished: true }]);
          expect(
            await sql`select count(*)::int as count from bookings b join sync_runs r on r.id = b.first_seen_run and r.kind = 'import'`,
          ).toEqual([{ count: 4000 }]);
        });
        expect(await loginInterrupted(store)).toBe(false);
      });
    });
  });

  test('an import whose op throws, crashes, returns without committing or has its commit refused leaves no run and no interrupted login', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const refused: Delivery = { ...delivery([first]), closingBalance: { ...closing, day: '2026-01-30' } };
        const ops: ((tx: AccountTransaction) => Promise<unknown>)[] = [
          async () => {
            throw new Error('import op failed');
          },
          crashing(database),
          async () => 'nothing committed',
          async (tx) =>
            tx.commit(committedState([first]), refused).then(
              () => 'committed',
              () => 'refused',
            ),
        ];
        const results = [];
        for (const op of ops) results.push(await store.withAccount(accountKey, window, op, asImport));
        expect(results).toEqual([
          { kind: 'failed', reason: 'stateWriteFailed' },
          { kind: 'failed', reason: 'stateWriteFailed' },
          'nothing committed',
          'refused',
        ]);
        await withClient(database, async (sql) => {
          expect(await counts(sql)).toMatchObject({ bookings: 0, runs: 0, open: 0 });
        });
        expect(await loginInterrupted(store)).toBe(false);
        expect(await store.withAccount(accountKey, window, async () => 'synced')).toBe('synced');
      });
    });
  });

  test('a sync delivery still journals its run as kind sync', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        await withClient(database, async (sql) => {
          const synced = await store.withAccount(accountKey, window, async (tx) => {
            expect(await runRows(sql)).toEqual([{ kind: 'sync', result: null, added: null, finished: false }]);
            await tx.commit(committedState([first]), delivery([first]));
            return 'synced';
          });
          expect(synced).toBe('synced');
          expect(await runRows(sql)).toEqual([{ kind: 'sync', result: 'complete', added: 1, finished: true }]);
        });
      });
    });
  });

  test('after a sync and an import, the last run, the last result and the last complete sync stay the sync’s while the runs list shows both', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const loginId = await listedLogin(harness, cookie, [listedAccount(fakeIng.iban)]);
      const accountId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, cookie, { iban: fakeIng.iban, displayName: 'Daily' }),
      );
      const { sql } = harness.server;
      const [row]: { account_key: string }[] = await sql`select account_key from accounts where id = ${accountId}`;
      const synced = syncWindow(null, accountDay(fakeNow()));
      harness.use(fakeIngBank('initial', 'mt940', { accountKey: row?.account_key ?? '', ...synced }).exchange);
      expect((await harness.call('POST', `/api/bank-logins/${loginId}/sync`, cookie)).status).toBe(202);
      await settled(harness, loginId, cookie);
      // The store stamps runs with this process's clock, so the seeded run takes the same clock: after the sync, before the import.
      const seededAt = new Date();
      await sql`insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, reason)
        values (${accountId}, ${seededAt}, ${seededAt}, ${synced.to}, ${synced.to}, 'noChange', 'transportFailed')`;
      const read = async () => {
        const listed = (await (await harness.call('GET', '/api/accounts', cookie)).json()) as { items: { id: string; lastRun: unknown }[] };
        const account = listed.items.find((entry) => entry.id === accountId);
        const overview = (await (await harness.call('GET', '/api/overview', cookie)).json()) as {
          banks: { items: { id: string; coveredFrom: string | null; lastCompleteSync: string | null }[] }[];
        };
        const item = overview.banks.flatMap((bank) => bank.items).find((entry) => entry.id === accountId);
        return {
          lastRun: account?.lastRun,
          lastResult: (await loginOf(harness, loginId, cookie)).accounts,
          lastCompleteSync: item?.lastCompleteSync,
          coveredFrom: item?.coveredFrom,
        };
      };
      const before = await read();
      expect(before.lastRun).toMatchObject({ result: 'noChange', reason: 'transportFailed' });
      expect(before.lastCompleteSync).not.toBeNull();

      const older = { from: '2025-09-01', to: dayBefore(synced.from) };
      const added = booking({ bookingDate: older.to, amountMinor: -700n, occurrence: 1 });
      const stores = await loadLoginStores(harness.server.app.db, harness.server.app.sessionKey, loginId);
      const imported = await stores?.bankStore.withAccount(
        row?.account_key ?? '',
        older,
        async (tx) => {
          const committed = tx.state.committed;
          if (committed === null) return 'not synced';
          await tx.commit(
            { ...tx.state, committed: { ...committed, rows: [...committed.rows, ...evidence([added])] } },
            { bookings: [added], added: 1, closingBalance: { day: older.to, amountMinor: 0n, currency: 'EUR' } },
          );
          return 'imported';
        },
        asImport,
      );
      expect(imported).toBe('imported');

      expect(await read()).toEqual({ ...before, coveredFrom: older.from });
      const runs = (await (await harness.call('GET', `/api/accounts/${accountId}/runs`, cookie)).json()) as {
        runs: { kind: string; windowFrom: string; result: string | null }[];
      };
      expect(runs.runs.map(({ kind, windowFrom, result }) => [kind, windowFrom, result])).toEqual([
        ['import', older.from, 'complete'],
        ['sync', synced.to, 'noChange'],
        ['sync', synced.from, 'complete'],
      ]);
      expect((await loginOf(harness, loginId, cookie)).interrupted).toBe(false);
    });
  });
});
