import { describe, expect, test } from 'bun:test';
import type { SortingDecisions } from '../../src/categories/sorting-decisions';
import { neededPayees } from '../../src/categories/sorting-kinds';
import { PostgresSortingReads, type SortingScope } from '../../src/storage/postgres-sorting-reads';
import { PostgresSortingWrites } from '../../src/storage/postgres-sorting-writes';
import type { ApiServer } from '../fixtures/api-server';
import { missing } from '../fixtures/manual-api';
import { grantViewer, type Reader, seedAccount, seedReader, seedRun } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { assignmentsOf, seedAssigned, seedCategory, seedNamed, seedRefusal, seedSuggestion, suggestionsOf } from '../fixtures/sorting-data';
import { databaseAvailable } from '../fixtures/test-database';

const ranAt = new Date('2026-12-04T10:00:00.000Z');

const older: SortingScope = { kind: 'older' };

const none: SortingDecisions = { set: [], suggested: [] };

function byPayee(bookingId: string, categoryId: string) {
  return { bookingId, categoryId, source: 'payee' as const };
}

function byModel(bookingId: string, categoryId: string) {
  return { bookingId, categoryId, source: 'model' as const };
}

describe.skipIf(!databaseAvailable)('the store of a sorting run', () => {
  const shared = sharedServer();

  /** A user whose first account, on their bank login, is empty. */
  async function sorterOf(
    name: string,
  ): Promise<{ server: ApiServer; user: Reader; reads: PostgresSortingReads; writes: PostgresSortingWrites }> {
    const server = shared();
    const user = await seedReader(server.app, server.sql, name);
    await server.sql`delete from bookings where account_id = ${user.held.accountId}`;
    return { server, user, reads: new PostgresSortingReads(server.app.db), writes: new PostgresSortingWrites(server.app.db) };
  }

  test('a run reads hand-made categories and open bookings of owned accounts alone, newest first', async () => {
    const { server, user, reads } = await sorterOf('read-alice');
    const { sql } = server;
    const bob = await seedReader(server.app, sql, 'read-bob');
    await sql`delete from bookings where account_id = ${bob.held.accountId}`;
    const joint = await seedAccount(sql, bob, 'read-joint');
    await sql`insert into account_access (account_id, user_id, role) values (${joint}, ${user.userId}, 'owner')`;
    await grantViewer(sql, user.userId, { accountId: bob.held.accountId });
    const own = user.held.accountId;
    await seedNamed(sql, own, await seedRun(sql, own), [
      { id: 'read-a', counterparty: 'Alpha', day: '2026-01-07' },
      { id: 'read-b', counterparty: 'Beta', day: '2026-01-07', amountMinor: 250n },
      { id: 'read-c', counterparty: null, day: '2026-01-06' },
      { id: 'read-hand', counterparty: 'Hand' },
      { id: 'read-automatic', counterparty: 'Automatic' },
      { id: 'read-refused', counterparty: 'Refused' },
    ]);
    await seedNamed(sql, joint, await seedRun(sql, joint), [{ id: 'read-joint', counterparty: 'Joint', day: '2026-01-08' }]);
    const viewedRun = await seedRun(sql, bob.held.accountId);
    await seedNamed(sql, bob.held.accountId, viewedRun, [
      { id: 'read-viewed', counterparty: 'Viewed' },
      { id: 'read-left', counterparty: 'Left over' },
    ]);
    const food = await seedCategory(sql, user.userId, 'Food');
    await seedAssigned(sql, user.userId, 'read-hand', food, 'user');
    await seedAssigned(sql, user.userId, 'read-left', food, 'user');
    await seedAssigned(sql, user.userId, 'read-automatic', food, 'payee');
    await seedRefusal(sql, user.userId, 'read-refused');
    await seedAssigned(sql, bob.userId, 'read-joint', await seedCategory(sql, bob.userId, 'Food'), 'user');
    expect((await reads.input(user.userId, older)).transferId).toBeUndefined();
    const transfer = (await server.app.categories.list(user.userId))[0]?.id;

    const input = await reads.input(user.userId.toUpperCase(), older);
    expect(input).toEqual({
      enabled: true,
      transferId: transfer,
      sorted: [
        {
          id: 'read-hand',
          day: '2026-01-05',
          categoryId: food,
          amountMinor: -100n,
          counterparty: 'Hand',
          description: 'text of read-hand',
        },
      ],
      open: [
        { id: 'read-joint', maySet: true, amountMinor: -100n, counterparty: 'Joint', description: 'text of read-joint' },
        { id: 'read-b', maySet: true, amountMinor: 250n, counterparty: 'Beta', description: 'text of read-b' },
        { id: 'read-a', maySet: true, amountMinor: -100n, counterparty: 'Alpha', description: 'text of read-a' },
        { id: 'read-c', maySet: true, amountMinor: -100n, counterparty: null, description: 'text of read-c' },
      ],
    });
  });

  test('a sync may set only what it stored first itself on an account of its login', async () => {
    const { server, user, reads } = await sorterOf('new-alice');
    const { sql } = server;
    const bob = await seedReader(server.app, sql, 'new-bob');
    const own = user.held.accountId;
    const joint = await seedAccount(sql, bob, 'new-joint');
    await sql`insert into account_access (account_id, user_id, role) values (${joint}, ${user.userId}, 'owner')`;
    await seedNamed(sql, own, await seedRun(sql, own), [{ id: 'new-before', counterparty: 'Alpha' }]);
    const afterRun = await reads.newestRun();
    const run = await seedRun(sql, own);
    expect(await reads.newestRun()).toBe(Number(run));
    await seedNamed(sql, own, run, [{ id: 'new-synced', counterparty: 'Alpha' }]);
    const imported = await seedRun(sql, own);
    await sql`update sync_runs set kind = 'import' where id = ${imported}`;
    await seedNamed(sql, own, imported, [{ id: 'new-imported', counterparty: 'Alpha' }]);
    await seedNamed(sql, joint, await seedRun(sql, joint), [{ id: 'new-elsewhere', counterparty: 'Alpha' }]);
    const maySet = async (scope: SortingScope) =>
      (await reads.input(user.userId, scope)).open.filter((booking) => booking.maySet).map(({ id }) => id);
    const { loginId } = user.held;
    expect(await maySet({ kind: 'sync', loginId: loginId.toUpperCase(), afterRun })).toEqual(['new-synced']);
    expect(await maySet({ kind: 'sync', loginId: bob.held.loginId, afterRun })).toEqual(['new-elsewhere']);
    expect(await maySet({ kind: 'sync', loginId, afterRun: null })).toEqual([]);
    expect((await reads.input(user.userId, { kind: 'sync', loginId, afterRun: null })).open).toHaveLength(4);
    expect(await maySet(older)).toHaveLength(4);
  });

  test('a run writes only what is still open, replaces every earlier suggestion and counts what it wrote', async () => {
    const { server, user, reads, writes } = await sorterOf('write-alice');
    const { sql } = server;
    const bob = await seedReader(server.app, sql, 'write-bob');
    await sql`delete from bookings where account_id = ${bob.held.accountId}`;
    await grantViewer(sql, user.userId, { accountId: bob.held.accountId });
    const own = user.held.accountId;
    const names = ['payee', 'model', 'suggested', 'picked', 'picked-too', 'refused', 'refused-too', 'homeless', 'homeless-too', 'stale'];
    const id = (name: string) => `write-${name}`;
    await seedNamed(
      sql,
      own,
      await seedRun(sql, own),
      names.map((name) => ({ id: id(name), counterparty: name })),
    );
    await seedNamed(sql, bob.held.accountId, await seedRun(sql, bob.held.accountId), [{ id: id('viewed'), counterparty: 'Viewed' }]);
    const [food, rent] = [await seedCategory(sql, user.userId, 'Food'), await seedCategory(sql, user.userId, 'Rent')];
    for (const name of ['picked', 'picked-too']) await seedAssigned(sql, user.userId, id(name), rent, 'user');
    for (const name of ['refused', 'refused-too']) await seedRefusal(sql, user.userId, id(name));
    for (const name of ['stale', 'suggested']) await seedSuggestion(sql, user.userId, id(name), rent);
    const deleted = missing;
    const decisions: SortingDecisions = {
      set: [
        byPayee(id('payee'), food),
        byModel(id('model'), food.toUpperCase()),
        byPayee(id('picked'), food),
        byPayee(id('refused'), food),
        byPayee(id('homeless'), deleted),
        byPayee(id('gone'), food),
        byPayee(id('viewed'), food),
      ],
      suggested: ['suggested', 'picked-too', 'refused-too', 'gone-too']
        .map((name) => ({ bookingId: id(name), categoryId: food }))
        .concat({ bookingId: id('homeless-too'), categoryId: deleted }),
    };
    expect(await writes.store(user.userId.toUpperCase(), older, decisions, 'sets', ranAt)).toBe('done');
    expect(await assignmentsOf(sql, user.userId)).toEqual([
      { booking_id: id('model'), category_id: food, source: 'model' },
      { booking_id: id('payee'), category_id: food, source: 'payee' },
      { booking_id: id('picked'), category_id: rent, source: 'user' },
      { booking_id: id('picked-too'), category_id: rent, source: 'user' },
    ]);
    expect(await suggestionsOf(sql, user.userId)).toEqual([{ booking_id: id('suggested'), category_id: food }]);
    expect(await reads.status(user.userId)).toEqual({ enabled: true, ranAt, model: 'sets', set: 2, suggested: 1, payees: 2 });

    const later = new Date('2026-12-05T10:00:00.000Z');
    expect(await writes.store(user.userId, older, none, null, later)).toBe('done');
    expect(await suggestionsOf(sql, user.userId)).toEqual([]);
    expect(await reads.status(user.userId)).toEqual({ enabled: true, ranAt: later, model: 'sets', set: 0, suggested: 0, payees: 2 });
  });

  test('while switched off a sync writes nothing and a run for older bookings suggests nothing', async () => {
    const { server, user, reads, writes } = await sorterOf('off-alice');
    const { sql } = server;
    const own = user.held.accountId;
    const ids = ['off-a', 'off-b', 'off-c'] as const;
    await seedNamed(
      sql,
      own,
      await seedRun(sql, own),
      ids.map((id) => ({ id, counterparty: id })),
    );
    const food = await seedCategory(sql, user.userId, 'Food');
    await seedAssigned(sql, user.userId, ids[2], food, 'model');
    await seedSuggestion(sql, user.userId, ids[1], food);
    const neverRun = { ranAt: null, model: null, set: 0, suggested: 0, payees: 0 };
    expect(await reads.status(user.userId)).toEqual({ enabled: true, ...neverRun });
    expect(await writes.setEnabled(user.userId.toUpperCase(), false)).toBe('done');
    expect(await suggestionsOf(sql, user.userId)).toEqual([]);
    expect(await reads.status(user.userId)).toEqual({ enabled: false, ...neverRun });
    expect((await reads.input(user.userId, older)).enabled).toBe(false);

    const decisions: SortingDecisions = { set: [byPayee(ids[0], food)], suggested: [{ bookingId: ids[1], categoryId: food }] };
    const sync: SortingScope = { kind: 'sync', loginId: user.held.loginId, afterRun: 0 };
    expect(await writes.store(user.userId, sync, decisions, 'notEnough', ranAt)).toBe('off');
    expect((await assignmentsOf(sql, user.userId)).map((row) => row.booking_id)).toEqual([ids[2]]);
    expect(await reads.status(user.userId)).toEqual({ enabled: false, ...neverRun });
    expect(await writes.store(user.userId, older, decisions, 'notEnough', ranAt)).toBe('done');
    expect((await assignmentsOf(sql, user.userId)).map((row) => row.booking_id)).toEqual([ids[0], ids[2]]);
    expect(await suggestionsOf(sql, user.userId)).toEqual([]);
    expect(await reads.status(user.userId)).toEqual({ enabled: false, ranAt, model: 'notEnough', set: 1, suggested: 0, payees: 0 });

    expect(await writes.setEnabled(user.userId, true)).toBe('done');
    expect(await writes.store(user.userId, sync, { ...decisions, set: [] }, null, ranAt)).toBe('done');
    expect(await suggestionsOf(sql, user.userId)).toEqual([{ booking_id: ids[1], category_id: food }]);
  });

  test('a user who is gone has nothing to sort and stores nothing', async () => {
    const { reads, writes } = await sorterOf('gone-alice');
    for (const id of [missing, 'not-an-id']) {
      expect(await reads.input(id, older)).toEqual({ enabled: true, sorted: [], open: [], transferId: undefined });
      expect(await reads.status(id)).toEqual({ enabled: true, ranAt: null, model: null, set: 0, suggested: 0, payees: 0 });
      expect(await writes.store(id, older, none, 'notEnough', ranAt)).toBe('userMissing');
      expect(await writes.setEnabled(id, false)).toBe('userMissing');
    }
  });

  test('the status counts payees sorted by hand across batches and stops at the needed number', async () => {
    const { server, user, reads } = await sorterOf('count-alice');
    const { sql } = server;
    const food = await seedCategory(sql, user.userId, 'Food');
    const seed = async (prefix: string, day: string, count: number, name: string) => {
      await sql`
        insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, counterparty, match_key,
          occurrence, text_digest, first_seen_run, last_seen_run, first_seen_at)
        select ${prefix} || n, ${user.held.accountId}, ${day}, ${day}, -100, 'EUR', 'booked', replace(${name}, '#', chr(96 + n % 26)),
          ${prefix}, n, 'text', ${run}, ${run}, now() from generate_series(1, ${count}::int) as n`;
      await sql`
        insert into booking_categories (user_id, booking_id, category_id) select ${user.userId}, id, ${food} from bookings where match_key = ${prefix}`;
    };
    const run = await seedRun(sql, user.held.accountId);
    await seed('count-same-', '2026-03-05', 1_500, 'Same');
    expect((await reads.status(user.userId)).payees).toBe(1);
    await seed('count-few-', '2026-02-05', 18, 'Shop #');
    expect((await reads.status(user.userId)).payees).toBe(19);
    await seed('count-more-', '2026-01-05', 25, 'Other #');
    expect((await reads.status(user.userId)).payees).toBe(neededPayees);
  });

  test('one run writes more bookings than one statement can bind', async () => {
    const { server, user, reads, writes } = await sorterOf('many-alice');
    const { sql } = server;
    const run = await seedRun(sql, user.held.accountId);
    await sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, counterparty, match_key,
        occurrence, text_digest, first_seen_run, last_seen_run, first_seen_at)
      select 'many-' || n, ${user.held.accountId}, '2026-11-15', '2026-11-15', -100, 'EUR', 'booked', 'Many', 'many', n, 'text', ${run},
        ${run}, now() from generate_series(1, 87000) as n`;
    const food = await seedCategory(sql, user.userId, 'Food');
    const { open } = await reads.input(user.userId, older);
    expect(open).toHaveLength(87_000);
    const decisions: SortingDecisions = {
      set: open.slice(0, 17_000).map(({ id }) => byPayee(id, food)),
      suggested: open.slice(17_000).map(({ id }) => ({ bookingId: id, categoryId: food })),
    };
    expect(await writes.store(user.userId, older, decisions, 'notEnough', ranAt)).toBe('done');
    expect(await reads.status(user.userId)).toMatchObject({ set: 17_000, suggested: 70_000 });
    expect(await writes.store(user.userId, older, none, null, ranAt)).toBe('done');
    expect(await suggestionsOf(sql, user.userId)).toEqual([]);
  }, 60_000);
});
