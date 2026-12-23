import { and, eq, sql } from 'drizzle-orm';
import type { StoredBalanceForecast } from '../forecast/balance-path';
import type { PlannedEvent } from '../forecast/forecast-types';
import { readViewOptions } from '../preferences/view-options';
import type { Database, Transaction } from './database';
import { eventsOf } from './postgres-forecast-settings';
import { type AccountFigures, accountFiguresIn } from './postgres-net-worth-reads';
import { lockOwnedAccounts } from './postgres-owned-account-locks';
import { requireReadCommitted } from './read-committed';
import { balanceForecasts, userViewOptions } from './schema';
import { isUuid } from './uuid-text';

/** Everything one run of the model reads, from one database snapshot. */
export interface BalanceForecastSource {
  readonly accounts: readonly AccountFigures[];
  readonly events: readonly PlannedEvent[];
  /** The accounts of the dashboard's trend that the user can still read; null for the default ones. */
  readonly trendAccounts: readonly string[] | null;
}

export interface BalanceForecastsOptions {
  readonly lockTimeoutMs?: number;
}

const readCommitted = { isolationLevel: 'read committed' } as const;
const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

const storeLockTimeoutMs = 10_000;

const noLayoutItems = { account: new Set<string>(), depot: new Set<string>(), category: new Set<string>() };

/** The user's newest forecast of the model, inside the caller's transaction. */
export async function balanceForecastOf(tx: Transaction, userId: string): Promise<StoredBalanceForecast | null> {
  const [row] = await tx.select().from(balanceForecasts).where(eq(balanceForecasts.userId, userId.toLowerCase()));
  if (row === undefined) return null;
  const { accountsKey, model, madeAt, historyFrom, through, lowMinor, middleMinor, highMinor, missCount, missMinor } = row;
  return {
    accountsKey,
    model,
    madeAt,
    historyFrom,
    path: { through, low: lowMinor, middle: middleMinor, high: highMinor },
    accuracy: missMinor === null ? null : { forecasts: missCount, averageMissMinor: missMinor },
  };
}

/** The accounts of the dashboard's trend that are among these readable ones, inside the caller's transaction; null for the default ones. */
export async function trendAccountsOf(
  tx: Transaction,
  userId: string,
  accounts: readonly AccountFigures[],
): Promise<readonly string[] | null> {
  const [row] = await tx
    .select({ options: userViewOptions.options })
    .from(userViewOptions)
    .where(and(eq(userViewOptions.userId, userId), eq(userViewOptions.page, 'dashboard')));
  return readViewOptions('dashboard', row?.options, new Set(accounts.map(({ id }) => id)), noLayoutItems).trendAccounts;
}

function rowOf({ accountsKey, model, madeAt, historyFrom, path, accuracy }: StoredBalanceForecast) {
  return {
    accountsKey,
    model,
    madeAt,
    historyFrom,
    through: path.through,
    lowMinor: [...path.low],
    middleMinor: [...path.middle],
    highMinor: [...path.high],
    missCount: accuracy?.forecasts ?? 0,
    missMinor: accuracy?.averageMissMinor ?? null,
  };
}

export class PostgresBalanceForecasts {
  readonly #db: Database;
  readonly #lockTimeoutMs: number;

  constructor(db: Database, { lockTimeoutMs = storeLockTimeoutMs }: BalanceForecastsOptions = {}) {
    this.#db = db;
    this.#lockTimeoutMs = lockTimeoutMs;
  }

  /** The user's accounts with their day history from `since`, their planned events and the accounts of the dashboard's trend. */
  source(rawUserId: string, since: string): Promise<BalanceForecastSource> {
    const userId = rawUserId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      const accounts = await accountFiguresIn(tx, userId, since);
      return { accounts, events: await eventsOf(tx, userId), trendAccounts: await trendAccountsOf(tx, userId, accounts) };
    }, snapshotRead);
  }

  /**
   * Puts the forecast of the accounts in place of the user's last one, while the user owns every one of them. Throws when
   * it has to wait too long for a lock.
   */
  async store(
    rawUserId: string,
    accountIds: readonly string[],
    forecast: StoredBalanceForecast,
  ): Promise<'done' | 'notOwned' | 'userMissing'> {
    if (!isUuid(rawUserId)) return 'userMissing';
    const userId = rawUserId.toLowerCase();
    const ids = [...new Set(accountIds.map((id) => id.toLowerCase()))];
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      // The runs of all users go one after another, so a run gives up rather than wait for one locked row.
      await tx.execute(sql`select set_config('lock_timeout', ${`${this.#lockTimeoutMs}ms`}, true)`);
      const owned = await lockOwnedAccounts(tx, userId, ids);
      if (owned === undefined) return 'userMissing';
      if (!ids.every((id) => owned.has(id))) return 'notOwned';
      const row = rowOf(forecast);
      await tx
        .insert(balanceForecasts)
        .values({ userId, ...row })
        .onConflictDoUpdate({ target: balanceForecasts.userId, set: row });
      return 'done';
    }, readCommitted);
  }
}
