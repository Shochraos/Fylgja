import { SQL } from 'bun';
import { type DepotOutcome, type DepotSyncResult, syncDepots } from '../../src/banking/depot-sync';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { type DepotScenario, fakeDepot, fakeDepotStatement } from '../../src/banking/fints/fake-ing-depot';
import { createIngConnection } from '../../src/banking/fints/ing-connection';
import { ingBankCode } from '../../src/banking/fints/ing-reader';
import type { DepotStatement } from '../../src/banking/fints/types';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { PostgresDepotStore } from '../../src/storage/postgres-depot-store';

interface HoldingRow {
  readonly position: number;
  readonly quantity: string;
  readonly quantity_kind: string;
  readonly price: string | null;
  readonly price_kind: string | null;
  readonly price_currency: string | null;
  readonly value_minor: string | null;
  readonly value_currency: string | null;
  readonly acquisition_price: string | null;
  readonly acquisition_currency: string | null;
}

interface StatementRow {
  readonly statement_date: string;
  readonly total_minor: string | null;
  readonly total_currency: string | null;
  readonly holding_count: number;
}

function expectedHoldings(statement: DepotStatement): HoldingRow[] {
  return statement.holdings.map((holding, index) => ({
    position: index + 1,
    quantity: holding.quantity,
    quantity_kind: holding.quantityKind,
    price: holding.price?.value ?? null,
    price_kind: holding.price?.kind ?? null,
    price_currency: holding.price?.kind === 'amount' ? holding.price.currency : null,
    value_minor: holding.value === undefined ? null : String(holding.value.amountMinor),
    value_currency: holding.value?.currency ?? null,
    acquisition_price: holding.acquisitionPrice?.value ?? null,
    acquisition_currency: holding.acquisitionPrice?.currency ?? null,
  }));
}

function depotRun(db: Database, key: CryptoKey, scenario: DepotScenario): Promise<DepotSyncResult> {
  const profile = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin, accounts: [], depots: [fakeDepot] };
  const connection = createIngConnection(profile, fakeIngBank(scenario).exchange, fakeNow);
  const logins = new PostgresAccountStore(db, key, [], ingBankCode);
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

async function storedRows(sql: SQL): Promise<{ statements: StatementRow[]; holdings: HoldingRow[] }> {
  const statements: StatementRow[] = await sql`select statement_date::text, total_minor::text, total_currency, holding_count
    from depot_statements order by id`;
  const holdings: HoldingRow[] = await sql`select position, quantity::text, quantity_kind, price::text, price_kind, price_currency,
    value_minor::text, value_currency, acquisition_price::text, acquisition_currency from depot_holdings order by statement_id, position`;
  return { statements, holdings };
}

function storedExactly({ statements, holdings }: { statements: StatementRow[]; holdings: HoldingRow[] }): boolean {
  const { statementDate, total } = fakeDepotStatement;
  const statement = {
    statement_date: statementDate,
    total_minor: total === undefined ? null : String(total.amountMinor),
    total_currency: total?.currency ?? null,
    holding_count: fakeDepotStatement.holdings.length,
  };
  return Bun.deepEquals(statements, [statement]) && Bun.deepEquals(holdings, expectedHoldings(fakeDepotStatement));
}

export async function depotHoldingsCheck(url: string, key: CryptoKey, label: string): Promise<[string, boolean]> {
  const db = openDatabase(url);
  const sql = new SQL(url);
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
