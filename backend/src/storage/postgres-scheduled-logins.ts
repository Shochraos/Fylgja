import { and, asc, eq, exists, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { storedSyncTime } from '../banking/automatic-sync';
import { ingBankCode } from '../banking/fints/ing-account-match';
import type { SyncTime } from '../sync-jobs/sync-time';
import type { Database } from './database';
import { accounts, bankLogins, depots, users } from './schema';

export interface ScheduledLogin {
  readonly id: string;
  readonly bankCode: string;
  readonly webSignInConfirmedAt: Date | null;
  readonly syncTime: SyncTime;
}

export class PostgresScheduledLogins {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async candidates(): Promise<readonly ScheduledLogin[]> {
    const tracksAccount = this.#db.select({ one: sql`1` }).from(accounts).where(eq(accounts.loginId, bankLogins.id));
    const tracksDepot = this.#db.select({ one: sql`1` }).from(depots).where(eq(depots.loginId, bankLogins.id));
    const rows = await this.#db
      .select({
        id: bankLogins.id,
        bankCode: bankLogins.bankCode,
        webSignInConfirmedAt: bankLogins.webSignInConfirmedAt,
        syncTime: bankLogins.syncTime,
      })
      .from(bankLogins)
      .innerJoin(users, and(eq(users.id, bankLogins.userId), isNull(users.disabledAt)))
      .where(
        and(
          eq(bankLogins.syncEnabled, true),
          eq(bankLogins.bankCode, ingBankCode),
          isNotNull(bankLogins.credentialsCiphertext),
          eq(bankLogins.authHalted, false),
          isNull(bankLogins.runStartedAt),
          isNull(bankLogins.approvalNeededAt),
          or(exists(tracksAccount), exists(tracksDepot)),
        ),
      )
      .orderBy(asc(bankLogins.createdAt), asc(bankLogins.id));
    return rows.map((row) => ({ ...row, syncTime: storedSyncTime(row.syncTime) }));
  }
}
