import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { pathDays } from '../../src/forecast/balance-path';
import { migrateDatabase } from '../../src/storage/migrate';
import { sqlOptions } from '../../src/storage/sql-options';
import { migrateBefore, withDatabase, withEmptyDatabase } from '../fixtures/earlier-migrations';
import { seedBareUser, seedHeldData } from '../fixtures/held-data';
import { databaseAvailable } from '../fixtures/test-database';

const firstForecastMigration = 22;

async function seedAssumptions(sql: SQL, basis: string): Promise<string> {
  const userId = await seedBareUser(sql, `basis-${basis}`);
  await sql`
    insert into forecast_assumptions (user_id, spending_basis, monthly_income_minor, investment_return, cash_warning_minor)
    values (${userId}, ${basis}, 9007199254740993, 5.25, 200000)`;
  return userId;
}

function insertForecast(
  sql: SQL,
  userId: string,
  row: { low?: number; middle?: number; high?: number; count?: number; miss?: number | null },
) {
  const { low = pathDays, middle = pathDays, high = pathDays, count = 0, miss = null } = row;
  return sql`
    insert into balance_forecasts (user_id, accounts_key, model, made_at, history_from, through, low_minor, middle_minor, high_minor,
      miss_count, miss_minor)
    values (${userId}, 'key', 'model', now(), '2026-01-01', '2026-12-16', array_fill(-1::bigint, array[${low}::int]),
      array_fill(0::bigint, array[${middle}::int]), array_fill(1::bigint, array[${high}::int]), ${count}, ${miss}::bigint)`;
}

describe.skipIf(!databaseAvailable)('balance forecast migration', () => {
  test('a stored 3m of 1.1 becomes automatic, the other averages and every other field stay, and the new tables take only complete rows', async () => {
    await withEmptyDatabase(async (database) => {
      await withDatabase(database, (db) => migrateBefore(db, firstForecastMigration));
      const sql = new SQL(sqlOptions(database));
      try {
        const [quarter, last, year] = [
          await seedAssumptions(sql, '3m'),
          await seedAssumptions(sql, 'lastMonth'),
          await seedAssumptions(sql, '12m'),
        ];
        await withDatabase(database, migrateDatabase);
        const rows = (await sql`
          select user_id, spending_basis, monthly_income_minor::text as income, investment_return::text as rate, cash_warning_minor::text as warning
          from forecast_assumptions`) as { user_id: string }[];
        const kept = { income: '9007199254740993', rate: '5.25', warning: '200000' };
        expect(new Map(rows.map(({ user_id, ...row }) => [user_id, row as unknown]))).toEqual(
          new Map<string, unknown>([
            [quarter, { spending_basis: 'automatic', ...kept }],
            [last, { spending_basis: 'lastMonth', ...kept }],
            [year, { spending_basis: '12m', ...kept }],
          ]),
        );
        await sql`update forecast_assumptions set spending_basis = '3m' where user_id = ${quarter}`;
        await expect(sql`update forecast_assumptions set spending_basis = '6m'`).rejects.toThrow(
          /forecast_assumptions_spending_basis_check/,
        );

        for (const [row, constraint] of [
          [{ low: pathDays - 1 }, 'low'],
          [{ middle: 0 }, 'middle'],
          [{ high: pathDays + 1 }, 'high'],
          [{ count: 7, miss: 1 }, 'miss_count'],
          [{ count: 1 }, 'miss'],
          [{ miss: 1 }, 'miss'],
        ] as const)
          await expect(insertForecast(sql, quarter, row)).rejects.toThrow(new RegExp(`balance_forecasts_${constraint}_check`));
        await insertForecast(sql, quarter, { count: 6, miss: 1 });
        await insertForecast(sql, last, {});

        const { accountId } = await seedHeldData(sql, quarter, 'forecast-login');
        const choose = (choice: string, paymentId: string) =>
          sql`insert into recurring_choices (user_id, payment_id, account_id, choice) values (${quarter}, ${paymentId}, ${accountId}, ${choice})`;
        await choose('confirmed', 'a');
        await choose('dismissed', 'b');
        await expect(choose('paused', 'c')).rejects.toThrow(/recurring_choices_choice_check/);
        await expect(choose('confirmed', 'a')).rejects.toThrow(/recurring_choices_user_id_payment_id_pk/);
      } finally {
        await sql.close();
      }
    });
  });
});
