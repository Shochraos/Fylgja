import { describe, expect, test } from 'bun:test';
import { drizzle } from 'drizzle-orm/bun-sql';
import type { NewGoal } from '../../src/goals/goal-input';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresGoalRule } from '../../src/storage/postgres-goal-rule';
import { PostgresGoals } from '../../src/storage/postgres-goals';
import * as schema from '../../src/storage/schema';
import { sqlOptions } from '../../src/storage/sql-options';
import { type ApiServer, withServer } from '../fixtures/api-server';
import { seedAccount, seedBookings, seedReader } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');

const fund: NewGoal = {
  kind: 'elsewhere',
  currency: 'EUR',
  name: 'Fund',
  targetMinor: 50_000n,
  targetDay: null,
  startingMinor: 0n,
};

async function seedGoal({ app }: ApiServer, userId: string, name: string): Promise<string> {
  const goal = await new PostgresGoals(app.db).create(userId, { ...fund, name }, now);
  if (typeof goal === 'string') throw new Error(goal);
  return goal.id;
}

describe.skipIf(!databaseAvailable)('the work of goal writes', () => {
  test('deleting a goal whose tags do not fit into the memory of a hash table stays a join', async () => {
    await withServer(async (server) => {
      const { app, sql } = server;
      const alice = await seedReader(app, sql, 'alice');
      const untagged = await seedAccount(sql, alice, 'untagged');
      const goal = await seedGoal(server, alice.userId, 'Fund');
      await sql`
        insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, match_key,
          occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
        select encode(sha256(convert_to(n::text, 'UTF8')), 'hex'), case when n % 2 = 0 then account_id else ${untagged}::uuid end,
          booking_date, value_date, amount_minor, currency, entry_status, description, 'many', n, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at
        from generate_series(1, 16000) n, (select * from bookings where account_id = ${alice.held.accountId} limit 1) one`;
      await sql`
        insert into goal_bookings (user_id, booking_id, goal_id, source)
        select ${alice.userId}, id, ${goal}, 'rule' from bookings where match_key = 'many' and account_id = ${alice.held.accountId}`;
      await sql`analyze`;
      const settings = app.settings.database;
      await sql.unsafe(`alter database ${settings.name} set work_mem = '64kB'`);
      await sql.unsafe(`alter database ${settings.name} set statement_timeout = '1500ms'`);
      const db = openDatabase(settings);
      try {
        expect(await new PostgresGoals(db).remove(alice.userId, goal)).toBe('done');
      } finally {
        await closeDatabase(db);
      }
      expect(await sql`select count(*)::int as n from goal_bookings`).toEqual([{ n: 0 }]);
    });
  });

  test('a rule run reads only the rejections of goals and bookings that match', async () => {
    await withServer(async (server) => {
      const { app, sql } = server;
      const alice = await seedReader(app, sql, 'alice');
      const goal = await seedGoal(server, alice.userId, 'Fund');
      const other = await seedGoal(server, alice.userId, 'Other');
      const payments = ['2026-01-05', '2026-02-05', '2026-03-05', '2026-04-05'].map((bookingDate) => ({
        bookingDate,
        amountMinor: -10_000n,
      }));
      const [first = '', second = '', rejected = '', next = '', unrelated = ''] = await seedBookings(sql, alice.held.accountId, [
        ...payments,
        { bookingDate: '2026-03-06', amountMinor: 700n },
      ]);
      for (const id of [first, second])
        await sql`insert into goal_bookings (user_id, booking_id, goal_id, source) values (${alice.userId}, ${id}, ${goal}, 'user')`;
      await sql`
        insert into goal_rejections (user_id, booking_id, goal_id)
        values (${alice.userId}, ${rejected}, ${goal}), (${alice.userId}, ${unrelated}, ${goal}), (${alice.userId}, ${unrelated}, ${other})`;
      const asked: unknown[] = [];
      const client = new Bun.SQL(sqlOptions(app.settings.database));
      const logQuery = (query: string, params: unknown[]) => {
        if (query.startsWith('select') && query.includes('from "goal_rejections"')) asked.push(...params);
      };
      const logged: Database = drizzle({ client, schema, logger: { logQuery } });
      try {
        expect(await new PostgresGoalRule(logged).match(alice.userId, null)).toEqual({ tagged: 1 });
      } finally {
        await client.close();
      }
      expect([...asked].sort()).toEqual([goal, rejected, next].sort());
      expect(await sql`select booking_id from goal_bookings where source = 'rule'`).toEqual([{ booking_id: next }]);
    });
  });
});
