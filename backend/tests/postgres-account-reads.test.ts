import { describe, expect, test } from 'bun:test';
import { withServer } from './fixtures/api-server';
import { bookingId, seedAccount, seedBookings, seedReader, seedRun } from './fixtures/read-api-data';
import { databaseAvailable } from './fixtures/test-database';

const noRange = { from: undefined, to: undefined };

describe.skipIf(!databaseAvailable)('PostgresAccountReads', () => {
  test('lists the user accounts by creation with the newest balance and run', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const second = await seedAccount(sql, alice, 'second');
      await seedReader(app, sql, 'bob');
      const { accountId } = alice.held;
      await sql`
        insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
        select ${accountId}, 'booked', 7, 'EUR', '2026-01-15T00:00:00Z', id from sync_runs where account_id = ${accountId}`;
      await seedRun(sql, accountId, '2030-03-01T08:00:00Z', null);
      const list = await app.accountReads.list(alice.userId);
      expect(list.map((account) => account.id)).toEqual([accountId, second]);
      expect(list[0]).toMatchObject({
        role: 'owner',
        through: '2026-01-31',
        balance: { amountMinor: 100_000n, currency: 'EUR', observedAt: new Date('2026-01-31T12:00:00Z') },
        lastRun: { startedAt: new Date('2030-03-01T08:00:00Z'), finishedAt: null, result: null, reason: null },
      });
      expect(list[1]).toMatchObject({ balance: null, through: null, lastRun: null });
      expect(await app.accountReads.list('00000000-0000-4000-8000-000000000000')).toEqual([]);
    });
  });

  test('pages bookings after a cursor by date then id, both descending', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const account = await seedAccount(sql, alice, 'paged');
      const ids = await seedBookings(sql, account, [
        { bookingDate: '2026-01-02', amountMinor: 1n },
        { bookingDate: '2026-01-03', amountMinor: 2n },
        { bookingDate: '2026-01-03', amountMinor: 3n },
        { bookingDate: '2026-01-04', amountMinor: 4n },
      ]);
      const sameDay = [ids[1] ?? '', ids[2] ?? ''].sort().reverse();
      const query = { ...noRange, after: undefined, limit: 2 };
      const first = await app.accountReads.bookings(alice.userId, account, query);
      expect(first.bookings.map((row) => row.id)).toEqual([ids[3] ?? '', sameDay[0] ?? '']);
      expect(first.next).toEqual({ bookingDate: '2026-01-03', id: sameDay[0] ?? '' });
      const rest = await app.accountReads.bookings(alice.userId, account, { ...query, after: first.next });
      expect(rest.bookings.map((row) => row.id)).toEqual([sameDay[1] ?? '', ids[0] ?? '']);
      expect(rest.next).toBeUndefined();
      const ranged = await app.accountReads.bookings(alice.userId, account, {
        from: '2026-01-03',
        to: '2026-01-03',
        after: undefined,
        limit: 10,
      });
      expect(ranged.bookings.map((row) => row.id).sort()).toEqual([...sameDay].sort());
      expect(bookingId(account, 0)).toBe(ids[0] ?? '');
    });
  });

  test('reads pending entries, balances by UTC day and runs newest first', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const { accountId } = alice.held;
      for (const [amount, observedAt] of [
        [5, '2026-01-31T23:30:00+00:00'],
        [6, '2026-02-01T00:15:00+01:00'],
        [7, '2026-02-01T00:00:00Z'],
      ] as const) {
        await sql`
          insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
          select account_id, 'booked', ${amount}, 'EUR', ${observedAt}::timestamptz, id from sync_runs where account_id = ${accountId}`;
      }
      expect((await app.accountReads.pending(accountId)).map((row) => row.position)).toEqual([1]);
      const january = await app.accountReads.balances(accountId, { from: '2026-01-31', to: '2026-01-31' });
      expect(january.map((row) => row.amountMinor)).toEqual([100_000n, 6n, 5n]);
      expect((await app.accountReads.balances(accountId, { from: '2026-02-01', to: undefined })).map((row) => row.amountMinor)).toEqual([
        7n,
      ]);
      await seedRun(sql, accountId, '2030-02-02T00:00:00Z');
      const runs = await app.accountReads.runs(accountId, 1);
      expect(runs).toEqual([
        {
          startedAt: new Date('2030-02-02T00:00:00Z'),
          finishedAt: new Date('2030-02-02T00:00:00Z'),
          windowFrom: '2026-01-01',
          windowTo: '2026-01-31',
          result: 'complete',
          reason: null,
          added: 2,
        },
      ]);
    });
  });
});
