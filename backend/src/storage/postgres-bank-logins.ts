import { and, asc, count, eq, TransactionRollbackError } from 'drizzle-orm';
import type { BankCredentials } from '../banking/bank-credentials';
import { requireValid } from '../banking/fints/checks';
import { maxLoginsPerUser } from '../banking/login-limits';
import type { Database, Transaction } from './database';
import type { PostgresBankCredentials } from './postgres-bank-credentials';
import { hasPostgresError } from './postgres-errors';
import { deleteLoginsWithData } from './postgres-login-deletion';
import { type LoginState, loginStateColumns, PostgresLoginState } from './postgres-login-state';
import { bankLogins } from './schema';
import { tryLoginLock } from './sync-locks';
import { isStoredUuid, isUuid } from './uuid-text';

export type { LastRun, LoginState, TrackedAccount, TrackedDepot } from './postgres-login-state';

export interface NewBankLogin {
  readonly bankCode: string;
  readonly label: string;
  readonly credentials: BankCredentials;
}

export type CreateBankLoginResult =
  | { readonly kind: 'created'; readonly id: string }
  | { readonly kind: 'loginDuplicate' }
  | { readonly kind: 'loginLimitReached' }
  | { readonly kind: 'notFound' };

const missingHolder = { sqlState: '23503', constraint: 'bank_logins_user_id_users_id_fk' } as const;

function selectLogins(db: Database, userId: string, loginId?: string) {
  const held = eq(bankLogins.userId, userId);
  return db
    .select(loginStateColumns)
    .from(bankLogins)
    .where(loginId === undefined ? held : and(held, eq(bankLogins.id, loginId)))
    .orderBy(asc(bankLogins.createdAt), asc(bankLogins.id));
}

async function heldLoginCount(tx: Transaction, userId: string): Promise<number> {
  const [row] = await tx.select({ held: count() }).from(bankLogins).where(eq(bankLogins.userId, userId));
  return row?.held ?? 0;
}

export class PostgresBankLogins {
  readonly #db: Database;
  readonly #credentials: PostgresBankCredentials;
  readonly #states: PostgresLoginState;

  constructor(db: Database, credentials: PostgresBankCredentials) {
    this.#db = db;
    this.#credentials = credentials;
    this.#states = new PostgresLoginState(db, credentials);
  }

  async create(userId: string, input: NewBankLogin, at: Date): Promise<CreateBankLoginResult> {
    if (!isUuid(userId)) return { kind: 'notFound' };
    const id = crypto.randomUUID();
    let refused: 'loginDuplicate' | 'loginLimitReached' = 'loginDuplicate';
    try {
      return await this.#db.transaction(
        async (tx) => {
          await tx.insert(bankLogins).values({ id, loginKey: id, bankCode: input.bankCode, label: input.label, userId, updatedAt: at });
          const saved = await this.#credentials.saveInTransaction(tx, id, input.credentials, at);
          if (saved === 'loginDuplicate') tx.rollback();
          requireValid(saved === 'saved', 'stateWriteFailed');
          if ((await heldLoginCount(tx, userId)) > maxLoginsPerUser) {
            refused = 'loginLimitReached';
            tx.rollback();
          }
          return { kind: 'created', id } as const;
        },
        { isolationLevel: 'read committed' },
      );
    } catch (error) {
      if (error instanceof TransactionRollbackError) return { kind: refused };
      if (hasPostgresError(error, missingHolder)) return { kind: 'notFound' };
      throw error;
    }
  }

  async heldBankCode(userId: string, loginId: string): Promise<string | undefined> {
    if (!isUuid(userId) || !isStoredUuid(loginId)) return undefined;
    const [row] = await this.#db
      .select({ bankCode: bankLogins.bankCode })
      .from(bankLogins)
      .where(and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId)));
    return row?.bankCode;
  }

  async heldLoginIds(userId: string): Promise<readonly string[]> {
    if (!isUuid(userId)) return [];
    const rows = await this.#db.select({ id: bankLogins.id }).from(bankLogins).where(eq(bankLogins.userId, userId));
    return rows.map((row) => row.id);
  }

  async list(userId: string): Promise<readonly LoginState[]> {
    if (!isUuid(userId)) return [];
    const rows = await selectLogins(this.#db, userId);
    return Promise.all(rows.map((row) => this.#states.of(row)));
  }

  async state(userId: string, loginId: string): Promise<LoginState | undefined> {
    if (!isUuid(userId) || !isStoredUuid(loginId)) return undefined;
    const [row] = await selectLogins(this.#db, userId, loginId);
    return row === undefined ? undefined : this.#states.of(row);
  }

  async rename(userId: string, loginId: string, label: string): Promise<'done' | 'notFound'> {
    if (!isUuid(userId) || !isStoredUuid(loginId)) return 'notFound';
    const renamed = await this.#db
      .update(bankLogins)
      .set({ label, updatedAt: new Date() })
      .where(and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId)))
      .returning({ id: bankLogins.id });
    return renamed.length === 1 ? 'done' : 'notFound';
  }

  async remove(userId: string, loginId: string): Promise<'done' | 'notFound' | 'syncRunning'> {
    if (!isUuid(userId) || !isStoredUuid(loginId)) return 'notFound';
    return this.#db.transaction(
      async (tx) => {
        const [held] = await tx
          .select({ id: bankLogins.id })
          .from(bankLogins)
          .where(and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId)));
        if (held === undefined) return 'notFound';
        const lock = await tryLoginLock(tx, held.id);
        if (lock === 'gone') return 'notFound';
        if (lock === 'busy') return 'syncRunning';
        return deleteLoginsWithData(tx, [held.id]);
      },
      { isolationLevel: 'read committed' },
    );
  }
}
