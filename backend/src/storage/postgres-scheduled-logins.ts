import { and, asc, eq, exists, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { Database } from './database';
import { accounts, bankLogins, depots } from './schema';

export interface ScheduledLogin {
  readonly id: string;
  readonly bankCode: string;
  readonly webSignInConfirmedAt: Date | null;
}

export class PostgresScheduledLogins {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async candidates(): Promise<readonly ScheduledLogin[]> {
    const tracksAccount = this.#db.select({ one: sql`1` }).from(accounts).where(eq(accounts.loginId, bankLogins.id));
    const tracksDepot = this.#db.select({ one: sql`1` }).from(depots).where(eq(depots.loginId, bankLogins.id));
    return this.#db
      .select({ id: bankLogins.id, bankCode: bankLogins.bankCode, webSignInConfirmedAt: bankLogins.webSignInConfirmedAt })
      .from(bankLogins)
      .where(
        and(
          isNotNull(bankLogins.userId),
          isNotNull(bankLogins.credentialsCiphertext),
          eq(bankLogins.authHalted, false),
          isNull(bankLogins.runStartedAt),
          isNull(bankLogins.approvalNeededAt),
          or(exists(tracksAccount), exists(tracksDepot)),
        ),
      )
      .orderBy(asc(bankLogins.createdAt), asc(bankLogins.id));
  }
}
