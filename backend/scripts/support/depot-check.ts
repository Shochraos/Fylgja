import { SQL } from 'bun';
import { type DepotOutcome, type DepotSyncResult, syncDepots } from '../../src/banking/depot-sync';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { type DepotScenario, fakeDepot, fakeDepotStatement } from '../../src/banking/fints/fake-ing-depot';
import { createIngConnection } from '../../src/banking/fints/ing-connection';
import { ingBankCode } from '../../src/banking/fints/ing-reader';
import type { DepotStatement } from '../../src/banking/fints/types';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { PostgresDepotStore } from '../../src/storage/postgres-depot-store';
import { sqlOptions } from '../../src/storage/sql-options';

interface HoldingRow {
  readonly position: number;
  readonly isin: string | null;
  readonly wkn: string | null;
  readonly name: string | null;
  readonly quantity: string;
  readonly quantity_kind: string;
  readonly price: string | null;
  readonly price_kind: string | null;
  readonly price_currency: string | null;
  readonly value_minor: string | null;
  readonly value_currency: string | null;
  readonly acquisition_price: string | null;
  readonly acquisition_currency: string | null;
  readonly price_date: string | null;
}

interface StatementRow {
  readonly statement_date: string;
  readonly total_minor: string | null;
  readonly total_currency: string | null;
  readonly holding_count: number;
}

interface DepotRow {
  readonly bank_code: string;
  readonly depot_number: string;
}

export interface StoredRows {
  readonly depots: readonly DepotRow[];
  readonly statements: readonly StatementRow[];
  readonly holdings: readonly HoldingRow[];
}

function expectedHoldings(statement: DepotStatement): HoldingRow[] {
  return statement.holdings.map((holding, index) => ({
    position: index + 1,
    isin: holding.isin ?? null,
    wkn: holding.wkn ?? null,
    name: holding.name ?? null,
    quantity: holding.quantity,
    quantity_kind: holding.quantityKind,
    price: holding.price?.value ?? null,
    price_kind: holding.price?.kind ?? null,
    price_currency: holding.price?.kind === 'amount' ? holding.price.currency : null,
    value_minor: holding.value === undefined ? null : String(holding.value.amountMinor),
    value_currency: holding.value?.currency ?? null,
    acquisition_price: holding.acquisitionPrice?.value ?? null,
    acquisition_currency: holding.acquisitionPrice?.currency ?? null,
    price_date: holding.priceDate ?? null,
  }));
}

function depotRun(db: Database, key: CryptoKey, scenario: DepotScenario): Promise<DepotSyncResult> {
  const profile = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin, accounts: [], depots: [fakeDepot] };
  const connection = createIngConnection(profile, fakeIngBank(scenario).exchange, fakeNow);
  const logins = new PostgresAccountStore(db, key, [], { loginKey: ingBankCode, bankCode: ingBankCode });
  const depots = new PostgresDepotStore(db, ingBankCode, [{ ...fakeDepot, bankCode: ingBankCode }]);
  return syncDepots(logins, depots, ingBankCode, [fakeDepot.depotKey], connection);
}

function outcomeOf(result: DepotSyncResult): DepotOutcome['result'] | undefined {
  return result.kind === 'synced' && result.depots.length === 1 ? result.depots[0]?.result : undefined;
}

function describe(result: DepotSyncResult): string {
  const outcome = outcomeOf(result) ?? result;
  return 'reason' in outcome && outcome.reason ? `${outcome.kind} (${outcome.reason})` : outcome.kind;
}

async function storedRows(sql: SQL): Promise<StoredRows> {
  const depots: DepotRow[] = await sql`select bank_code, depot_number from depots order by id`;
  const statements: StatementRow[] = await sql`select statement_date::text, total_minor::text, total_currency, holding_count
    from depot_statements order by id`;
  const holdings: HoldingRow[] = await sql`select position, isin, wkn, name, quantity::text, quantity_kind, price::text, price_kind,
    price_currency, value_minor::text, value_currency, acquisition_price::text, acquisition_currency, price_date::text
    from depot_holdings order by statement_id, position`;
  return { depots, statements, holdings };
}

export function expectedRows(): StoredRows {
  const { statementDate, total } = fakeDepotStatement;
  const statement = {
    statement_date: statementDate,
    total_minor: total === undefined ? null : String(total.amountMinor),
    total_currency: total?.currency ?? null,
    holding_count: fakeDepotStatement.holdings.length,
  };
  const depot = { bank_code: ingBankCode, depot_number: fakeDepot.depotNumber };
  return { depots: [depot], statements: [statement], holdings: expectedHoldings(fakeDepotStatement) };
}

export function storedExactly({ depots, statements, holdings }: StoredRows): boolean {
  const expected = expectedRows();
  return (
    Bun.deepEquals(depots, expected.depots) &&
    Bun.deepEquals(statements, expected.statements) &&
    Bun.deepEquals(holdings, expected.holdings)
  );
}

export async function depotHoldingsCheck(database: DatabaseSettings, key: CryptoKey, label: string): Promise<[string, boolean]> {
  const db = openDatabase(database);
  const sql = new SQL(sqlOptions(database));
  try {
    const first = await depotRun(db, key, 'depot');
    if (outcomeOf(first)?.kind !== 'saved') return [`${label}: ${describe(first)}`, false];
    const saved = await storedRows(sql);
    const total = await depotRun(db, key, 'depot-total');
    const after = await storedRows(sql);
    const refused = outcomeOf(total);
    const held =
      storedExactly(saved) && refused?.kind === 'incomplete' && refused.reason === 'depotIncomplete' && Bun.deepEquals(after, saved);
    const added = after.statements.length === saved.statements.length ? 'no snapshot added' : 'snapshot added';
    const counts = `${saved.statements.length} snapshot with ${saved.holdings.length} holdings`;
    return [`${label}: ${counts}; depot-total: ${describe(total)}, ${added}`, held];
  } finally {
    await sql.close();
    await closeDatabase(db);
  }
}
