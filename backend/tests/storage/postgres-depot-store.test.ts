import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { asc } from 'drizzle-orm';
import type { StoreDepot } from '../../src/banking/depot-store';
import { fakeDepotStatement, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import type { DepotStatement } from '../../src/banking/fints/types';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresDepotStore } from '../../src/storage/postgres-depot-store';
import { depotHoldings } from '../../src/storage/schema';
import { expectNoCanaries } from '../fixtures/canaries';
import { big, counts, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const loginKey = '50010517';
const depot: StoreDepot = { depotKey: 'store-test-depot', bankCode: loginKey, depotNumber: '0000000045' };
const other: StoreDepot = { depotKey: 'store-test-other', bankCode: loginKey, depotNumber: '0000000046' };
const exact: DepotStatement = {
  statementDate: '2026-01-31',
  holdings: [
    ...fakeDepotStatement.holdings,
    {
      isin: 'DE000A1EWWW0',
      name: '',
      quantity: '123456789012345.1234567891',
      quantityKind: 'units',
      price: { kind: 'amount', value: '-0.0000000001', currency: 'USD' },
      value: { amountMinor: big, currency: 'EUR' },
      acquisitionPrice: { value: '999999999999999.9999999999', currency: 'CHF' },
    },
    { wkn: 'A0B1C2', quantity: '0', quantityKind: 'nominal' },
  ],
  total: { amountMinor: big + 1432500n, currency: 'EUR' },
};
const json = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item));

async function seedLogin(sql: SQL, key = loginKey): Promise<string> {
  const [row]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, updated_at) values (${key}, ${key}, now()) returning id`;
  if (!row) throw new Error('no login');
  return row.id;
}

async function withDepotDatabase(run: (database: DatabaseSettings, db: Database, sql: SQL) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run(database, db, sql));
    } finally {
      await closeDatabase(db);
    }
  });
}

function storedHoldings(db: Database) {
  return db.select().from(depotHoldings).orderBy(asc(depotHoldings.statementId), asc(depotHoldings.position));
}

async function depotCounts(sql: SQL) {
  const [row]: { depots: number; statements: number; holdings: number; pending: number }[] = await sql`
    select (select count(*)::int from depots) as depots,
      (select count(*)::int from depot_statements) as statements,
      (select count(*)::int from depot_holdings) as holdings,
      (select count(*)::int from pending_bookings) as pending`;
  return row;
}

const empty = { depots: 0, statements: 0, holdings: 0, pending: 0 };
const noBankData = { bookings: 0, snapshots: 0, states: 0, runs: 0, open: 0 };

describe.skipIf(!databaseAvailable)('PostgresDepotStore', () => {
  test('stores a snapshot digit for digit and touches no booking table', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      const loginId = await seedLogin(sql);
      const before = Date.now();
      expect(await new PostgresDepotStore(db, loginKey, [depot, other]).saveDepotStatement(depot.depotKey, exact)).toEqual({
        kind: 'saved',
      });
      const [depotRow]: { depot_key: string; bank_code: string; depot_number: string; login_id: string }[] =
        await sql`select depot_key, bank_code, depot_number, login_id from depots`;
      expect(depotRow).toEqual({ depot_key: depot.depotKey, bank_code: loginKey, depot_number: '0000000045', login_id: loginId });
      const statements: { statement_date: string; total: string; total_currency: string; holding_count: number; observed: number }[] =
        await sql`select statement_date::text, total_minor::text as total, total_currency, holding_count,
          extract(epoch from observed_at)::float8 * 1000 as observed from depot_statements`;
      expect(statements).toHaveLength(1);
      expect(statements[0]).toMatchObject({
        statement_date: '2026-01-31',
        total: '9007199256173493',
        total_currency: 'EUR',
        holding_count: 4,
      });
      expect(statements[0]?.observed).toBeGreaterThanOrEqual(before - 1000);
      expect(statements[0]?.observed).toBeLessThanOrEqual(Date.now() + 1000);
      const texts = await sql`
        select position, quantity::text, price::text, acquisition_price::text, value_minor::text
        from depot_holdings order by position`;
      expect(texts).toEqual([
        { position: 1, quantity: '50', price: '89.5', acquisition_price: '81.25', value_minor: '447500' },
        { position: 2, quantity: '10000', price: '98.5', acquisition_price: null, value_minor: '985000' },
        {
          position: 3,
          quantity: '123456789012345.1234567891',
          price: '-0.0000000001',
          acquisition_price: '999999999999999.9999999999',
          value_minor: '9007199254740993',
        },
        { position: 4, quantity: '0', price: null, acquisition_price: null, value_minor: null },
      ]);
      const rows = await storedHoldings(db);
      expect(rows.map(({ id: _id, statementId: _statement, ...row }) => row)).toEqual([
        {
          position: 1,
          isin: 'DE0005190003',
          wkn: '519000',
          name: 'BAYERISCHE MOTOREN WERKE AG STAMMAKTIEN EO 1',
          quantity: '50',
          quantityKind: 'units',
          price: '89.5',
          priceKind: 'amount',
          priceCurrency: 'EUR',
          priceDate: '2026-01-30',
          valueMinor: 447500n,
          valueCurrency: 'EUR',
          acquisitionPrice: '81.25',
          acquisitionCurrency: 'EUR',
        },
        {
          position: 2,
          isin: 'DE0001102580',
          wkn: '110258',
          name: 'BUNDESREP.DEUTSCHLAND ANL.V.2021',
          quantity: '10000',
          quantityKind: 'nominal',
          price: '98.5',
          priceKind: 'percent',
          priceCurrency: null,
          priceDate: '2026-01-30',
          valueMinor: 985000n,
          valueCurrency: 'EUR',
          acquisitionPrice: null,
          acquisitionCurrency: null,
        },
        {
          position: 3,
          isin: 'DE000A1EWWW0',
          wkn: null,
          name: '',
          quantity: '123456789012345.1234567891',
          quantityKind: 'units',
          price: '-0.0000000001',
          priceKind: 'amount',
          priceCurrency: 'USD',
          priceDate: null,
          valueMinor: big,
          valueCurrency: 'EUR',
          acquisitionPrice: '999999999999999.9999999999',
          acquisitionCurrency: 'CHF',
        },
        {
          position: 4,
          isin: null,
          wkn: 'A0B1C2',
          name: null,
          quantity: '0',
          quantityKind: 'nominal',
          price: null,
          priceKind: null,
          priceCurrency: null,
          priceDate: null,
          valueMinor: null,
          valueCurrency: null,
          acquisitionPrice: null,
          acquisitionCurrency: null,
        },
      ]);
      expect(await counts(sql)).toEqual(noBankData);
      expect((await depotCounts(sql))?.pending).toBe(0);
    });
  });

  test('a second read appends a second snapshot to the same depot row', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      await seedLogin(sql);
      const store = new PostgresDepotStore(db, loginKey, [depot]);
      expect(await store.saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({ kind: 'saved' });
      const first = await storedHoldings(db);
      const second: DepotStatement = { statementDate: '2026-02-01', holdings: [exact.holdings[2] as DepotStatement['holdings'][number]] };
      expect(await new PostgresDepotStore(db, loginKey, [depot]).saveDepotStatement(depot.depotKey, second)).toEqual({ kind: 'saved' });
      expect(await depotCounts(sql)).toEqual({ depots: 1, statements: 2, holdings: 3, pending: 0 });
      const statements = await sql`
        select s.id::int as id, d.depot_key, s.statement_date::text, s.total_minor::text as total, s.holding_count
        from depot_statements s join depots d on d.id = s.depot_id order by s.id`;
      expect(statements).toEqual([
        { id: 1, depot_key: depot.depotKey, statement_date: '2026-01-31', total: '1432500', holding_count: 2 },
        { id: 2, depot_key: depot.depotKey, statement_date: '2026-02-01', total: null, holding_count: 1 },
      ]);
      const all = await storedHoldings(db);
      expect(all.slice(0, 2)).toEqual(first);
      expect(all.map((row) => [row.statementId, row.position, row.quantity])).toEqual([
        [1, 1, '50'],
        [1, 2, '10000'],
        [2, 1, '123456789012345.1234567891'],
      ]);
      expect(await counts(sql)).toEqual(noBankData);
    });
  });

  test('saves an empty statement with no holdings', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      await seedLogin(sql);
      const store = new PostgresDepotStore(db, loginKey, [depot]);
      expect(await store.saveDepotStatement(depot.depotKey, { statementDate: '2026-01-31', holdings: [] })).toEqual({ kind: 'saved' });
      expect(await depotCounts(sql)).toEqual({ depots: 1, statements: 1, holdings: 0, pending: 0 });
    });
  });

  test.each([
    ['another depot number', { ...depot, depotNumber: '45' }],
    ['another bank code', { ...depot, bankCode: '12345678' }],
  ])('a stored depot with %s refuses the configured one and writes nothing', async (_label, changed) => {
    await withDepotDatabase(async (_database, db, sql) => {
      await seedLogin(sql);
      expect(await new PostgresDepotStore(db, loginKey, [depot]).saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({
        kind: 'saved',
      });
      const before = await storedHoldings(db);
      const result = await new PostgresDepotStore(db, loginKey, [changed]).saveDepotStatement(depot.depotKey, exact);
      expect(result).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
      expect(await depotCounts(sql)).toEqual({ depots: 1, statements: 1, holdings: 2, pending: 0 });
      expect(await storedHoldings(db)).toEqual(before);
      expect(await sql`select depot_number, bank_code from depots`).toEqual([{ depot_number: depot.depotNumber, bank_code: loginKey }]);
    });
  });

  test('a depot stored under another login refuses the configured one and writes nothing', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      await seedLogin(sql);
      await seedLogin(sql, '12345678');
      expect(await new PostgresDepotStore(db, loginKey, [depot]).saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({
        kind: 'saved',
      });
      const moved = await new PostgresDepotStore(db, '12345678', [depot]).saveDepotStatement(depot.depotKey, fakeDepotStatement);
      expect(moved).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
      expect(await depotCounts(sql)).toEqual({ depots: 1, statements: 1, holdings: 2, pending: 0 });
    });
  });

  test('a depot number already stored under another key on the login, with or without leading zeros, refuses the configured one and writes nothing', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      const loginId = await seedLogin(sql);
      await sql`insert into depots (depot_key, bank_code, depot_number, created_at, login_id) values ('d-api', ${loginKey}, '0000000045', now(), ${loginId})`;
      for (const depotNumber of ['0000000045', '45']) {
        const configured = { ...depot, depotNumber };
        const store = new PostgresDepotStore(db, loginKey, [configured]);
        expect(await store.saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({
          kind: 'failed',
          reason: 'accountKeyMismatch',
        });
      }
      expect(await depotCounts(sql)).toEqual({ depots: 1, statements: 0, holdings: 0, pending: 0 });
      expect(await new PostgresDepotStore(db, loginKey, [other]).saveDepotStatement(other.depotKey, fakeDepotStatement)).toEqual({
        kind: 'saved',
      });
      expect(await new PostgresDepotStore(db, loginKey, [other]).saveDepotStatement(other.depotKey, fakeDepotStatement)).toEqual({
        kind: 'saved',
      });
    });
  });

  test('a depot whose bank code differs from its UUID login bank code saves nothing and is accountKeyMismatch', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      const uuidKey = crypto.randomUUID();
      await sql`insert into bank_logins (id, login_key, bank_code, updated_at) values (${uuidKey}, ${uuidKey}, ${loginKey}, now())`;
      const foreign = new PostgresDepotStore(db, uuidKey, [{ ...depot, bankCode: '12345678' }]);
      expect(await foreign.saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({
        kind: 'failed',
        reason: 'accountKeyMismatch',
      });
      expect(await depotCounts(sql)).toEqual(empty);
      const matching = new PostgresDepotStore(db, uuidKey, [depot]);
      expect(await matching.saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({ kind: 'saved' });
    });
  });

  test('an unknown depot key, an invalid profile, an invalid statement or a missing login writes nothing', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      const store = new PostgresDepotStore(db, loginKey, [depot]);
      expect(await store.saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
      await seedLogin(sql);
      expect(await store.saveDepotStatement(other.depotKey, fakeDepotStatement)).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
      const invalid = { ...exact, holdings: [{ ...exact.holdings[0], quantity: '50.0', name: privateCanary }] } as DepotStatement;
      const refused = await store.saveDepotStatement(depot.depotKey, invalid);
      expect(refused).toEqual({ kind: 'failed', reason: 'readResultInvalid' });
      expectNoCanaries(json(refused), '');
      const twice = new PostgresDepotStore(db, loginKey, [depot, { ...other, depotKey: depot.depotKey }]);
      expect(await twice.saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({ kind: 'failed', reason: 'invalidProfile' });
      const badNumber = new PostgresDepotStore(db, loginKey, [{ ...depot, depotNumber: 'DE45' }]);
      expect(await badNumber.saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({ kind: 'failed', reason: 'invalidProfile' });
      expect(await depotCounts(sql)).toEqual(empty);
    });
  });

  test('a database refusal rolls the whole snapshot back and reports deliveryFailed without its text', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      await seedLogin(sql);
      await sql.unsafe(`
        create function refuse_holding() returns trigger language plpgsql as $$
        begin
          if new.position = 2 then raise exception '${privateCanary}'; end if;
          return new;
        end $$;
        create trigger refuse_holding before insert on depot_holdings for each row execute function refuse_holding();`);
      const result = await new PostgresDepotStore(db, loginKey, [depot]).saveDepotStatement(depot.depotKey, fakeDepotStatement);
      expect(result).toEqual({ kind: 'failed', reason: 'deliveryFailed' });
      expectNoCanaries(json(result), '');
      expect(await depotCounts(sql)).toEqual(empty);
    });
  });

  test('a read-back that differs from the statement reports stateWriteFailed and writes nothing', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      await seedLogin(sql);
      await sql.unsafe(`
        create function pad_quantity() returns trigger language plpgsql as $$
        begin
          new.quantity := new.quantity::numeric(30, 10);
          return new;
        end $$;
        create trigger pad_quantity before insert on depot_holdings for each row execute function pad_quantity();`);
      const result = await new PostgresDepotStore(db, loginKey, [depot]).saveDepotStatement(depot.depotKey, fakeDepotStatement);
      expect(result).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
      expect(await depotCounts(sql)).toEqual(empty);
    });
  });

  test('a statement row that differs on read-back reports stateWriteFailed and writes nothing', async () => {
    await withDepotDatabase(async (_database, db, sql) => {
      await seedLogin(sql);
      await sql.unsafe(`
        create function shift_date() returns trigger language plpgsql as $$
        begin
          new.statement_date := new.statement_date - 1;
          return new;
        end $$;
        create trigger shift_date before insert on depot_statements for each row execute function shift_date();`);
      const result = await new PostgresDepotStore(db, loginKey, [depot]).saveDepotStatement(depot.depotKey, fakeDepotStatement);
      expect(result).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
      expect(await depotCounts(sql)).toEqual(empty);
    });
  });
});
