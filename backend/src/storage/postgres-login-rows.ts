import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { LoginState } from '../banking/account-store';
import { isLoginState, sameLoginState } from '../banking/account-store-checks';
import { requireValid } from '../banking/fints/checks';
import { isSession } from '../banking/state-values';
import type { Database } from './database';
import { accounts, bankLogins, syncRuns } from './schema';
import { openSession, sealSession } from './session-cipher';

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type SessionPolicy = 'open' | 'unopened' | 'discardUnreadable' | 'discard';
export type Saved = 'saved' | 'halted';

export interface LoadedLogin extends LoginState {
  readonly ciphertext: Uint8Array | null;
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export class LoginRows {
  readonly #key: CryptoKey;
  readonly #loginKey: string;

  constructor(sessionKey: CryptoKey, loginKey: string) {
    this.#key = sessionKey;
    this.#loginKey = loginKey;
  }

  async load(tx: Transaction, loginId: string, policy: SessionPolicy = 'open'): Promise<LoadedLogin> {
    const [row] = await tx
      .select({ authHalted: bankLogins.authHalted, ciphertext: bankLogins.sessionCiphertext })
      .from(bankLogins)
      .where(eq(bankLogins.id, loginId));
    requireValid(row, 'stateUnreadable');
    let session: string | null = null;
    if (row.ciphertext !== null && policy !== 'discard' && policy !== 'unopened') {
      const opened = await openSession(this.#key, this.#loginKey, row.ciphertext);
      requireValid(opened.kind !== 'unknownFormat', 'sessionFormatUnknown');
      const readable = opened.kind === 'opened' && isSession(opened.session);
      requireValid(readable || policy === 'discardUnreadable', 'sessionUnreadable');
      session = readable ? opened.session : null;
    }
    return { authHalted: row.authHalted, session, ciphertext: row.ciphertext };
  }

  #accountsOf(tx: Transaction, loginId: string) {
    return tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.loginId, loginId));
  }

  async interrupted(tx: Transaction, loginId: string): Promise<boolean> {
    const journal = await tx
      .select({ id: bankLogins.id })
      .from(bankLogins)
      .where(and(eq(bankLogins.id, loginId), isNotNull(bankLogins.runStartedAt)));
    if (journal.length > 0) return true;
    const runs = await tx
      .select({ id: syncRuns.id })
      .from(syncRuns)
      .where(and(inArray(syncRuns.accountId, this.#accountsOf(tx, loginId)), isNull(syncRuns.finishedAt)))
      .limit(1);
    return runs.length > 0;
  }

  async write(tx: Transaction, loginId: string, expected: LoadedLogin, next: LoginState, closeJournal: boolean): Promise<void> {
    requireValid(isLoginState(next), 'stateWriteFailed');
    const [row] = await tx
      .select({ authHalted: bankLogins.authHalted, ciphertext: bankLogins.sessionCiphertext })
      .from(bankLogins)
      .where(eq(bankLogins.id, loginId))
      .for('update');
    requireValid(row && row.authHalted === expected.authHalted && sameBytes(row.ciphertext, expected.ciphertext), 'stateWriteFailed');
    const sessionCiphertext = next.session === null ? null : await sealSession(this.#key, this.#loginKey, next.session);
    const set = { authHalted: next.authHalted, sessionCiphertext, updatedAt: new Date() };
    const written = await tx
      .update(bankLogins)
      .set(closeJournal ? { ...set, runStartedAt: null } : set)
      .where(eq(bankLogins.id, loginId))
      .returning({ id: bankLogins.id, runStartedAt: bankLogins.runStartedAt });
    requireValid(written.length === 1 && (!closeJournal || written[0]?.runStartedAt === null), 'stateWriteFailed');
  }

  async commit(tx: Transaction, loginId: string, expected: LoadedLogin, next: LoginState): Promise<void> {
    await this.write(tx, loginId, expected, next, true);
    requireValid(sameLoginState(await this.load(tx, loginId), next), 'stateWriteFailed');
  }

  async saveSession(tx: Transaction, loginId: string, session: string): Promise<Saved> {
    requireValid(isSession(session), 'stateWriteFailed');
    const [row] = await tx.select({ authHalted: bankLogins.authHalted }).from(bankLogins).where(eq(bankLogins.id, loginId)).for('update');
    requireValid(row, 'stateWriteFailed');
    if (row.authHalted) return 'halted';
    const sessionCiphertext = await sealSession(this.#key, this.#loginKey, session);
    await tx.update(bankLogins).set({ sessionCiphertext, updatedAt: new Date() }).where(eq(bankLogins.id, loginId));
    requireValid(sameLoginState(await this.load(tx, loginId), { authHalted: false, session }), 'stateWriteFailed');
    return 'saved';
  }

  async openJournal(db: Database, loginId: string): Promise<void> {
    const opened = await db
      .update(bankLogins)
      .set({ runStartedAt: new Date() })
      .where(eq(bankLogins.id, loginId))
      .returning({ id: bankLogins.id });
    requireValid(opened.length === 1, 'stateWriteFailed');
  }

  async recover(tx: Transaction, loginId: string): Promise<boolean> {
    const now = new Date();
    const [login] = await tx
      .select({ runStartedAt: bankLogins.runStartedAt })
      .from(bankLogins)
      .where(eq(bankLogins.id, loginId))
      .for('update');
    requireValid(login, 'stateUnreadable');
    const interrupted = await tx
      .update(syncRuns)
      .set({ finishedAt: now, result: 'interrupted', reason: 'interruptedRun' })
      .where(and(inArray(syncRuns.accountId, this.#accountsOf(tx, loginId)), isNull(syncRuns.finishedAt)))
      .returning({ id: syncRuns.id });
    if (interrupted.length === 0 && login.runStartedAt === null) return false;
    const halted = await tx
      .update(bankLogins)
      .set({ authHalted: true, runStartedAt: null, updatedAt: now })
      .where(eq(bankLogins.id, loginId))
      .returning({ id: bankLogins.id });
    requireValid(halted.length === 1, 'stateWriteFailed');
    return true;
  }
}
