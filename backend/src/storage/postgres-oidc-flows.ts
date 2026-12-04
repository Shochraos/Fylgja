import { and, eq, gt, lte } from 'drizzle-orm';
import type { OidcFlowRecord, OidcFlowStore } from '../auth/auth-store';
import type { Database } from './database';
import { oidcFlows } from './schema';

const flowColumns = {
  stateHash: oidcFlows.stateHash,
  bindingHash: oidcFlows.browserBindingHash,
  nonce: oidcFlows.nonce,
  codeVerifier: oidcFlows.codeVerifier,
  purpose: oidcFlows.purpose,
  userId: oidcFlows.userId,
  expiresAt: oidcFlows.expiresAt,
};

export class PostgresOidcFlowStore implements OidcFlowStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async create(flow: OidcFlowRecord, now: Date): Promise<void> {
    await this.#db.delete(oidcFlows).where(lte(oidcFlows.expiresAt, now));
    await this.#db.insert(oidcFlows).values({
      stateHash: flow.stateHash,
      browserBindingHash: flow.bindingHash,
      nonce: flow.nonce,
      codeVerifier: flow.codeVerifier,
      purpose: flow.purpose,
      userId: flow.userId,
      expiresAt: flow.expiresAt,
    });
  }

  async consume(stateHash: Uint8Array, bindingHash: Uint8Array, now: Date): Promise<OidcFlowRecord | undefined> {
    const [row] = await this.#db
      .delete(oidcFlows)
      .where(and(eq(oidcFlows.stateHash, stateHash), eq(oidcFlows.browserBindingHash, bindingHash), gt(oidcFlows.expiresAt, now)))
      .returning(flowColumns);
    return row;
  }
}
