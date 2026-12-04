import { and, eq, isNull } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import type { Database } from './database';
import type { Transaction } from './postgres-login-rows';
import { bankLogins, users } from './schema';

export type HolderResult = 'ready' | 'loginUnowned' | 'ownerUnknown';

export interface HeldLogin {
  readonly loginKey: string;
  readonly bankCode: string;
}

interface HolderFacts {
  readonly anyUser: boolean;
  readonly owner: string | undefined;
  readonly ownerId: string | undefined;
}

type HolderDecision = { readonly kind: 'keep'; readonly result: HolderResult } | { readonly kind: 'assign'; readonly userId: string };

function decideHolder({ anyUser, owner, ownerId }: HolderFacts): HolderDecision {
  if (!anyUser) return { kind: 'keep', result: owner === undefined ? 'ready' : 'ownerUnknown' };
  if (ownerId !== undefined) return { kind: 'assign', userId: ownerId };
  return { kind: 'keep', result: owner === undefined ? 'loginUnowned' : 'ownerUnknown' };
}

class HolderRefused extends Error {
  readonly result: Exclude<HolderResult, 'ready'>;

  constructor(result: Exclude<HolderResult, 'ready'>) {
    super(result);
    this.result = result;
  }
}

async function lockLogin(tx: Transaction, { loginKey, bankCode }: HeldLogin): Promise<{ id: string; userId: string | null }> {
  await tx.insert(bankLogins).values({ loginKey, bankCode, updatedAt: new Date() }).onConflictDoNothing({ target: bankLogins.loginKey });
  const [row] = await tx
    .select({ id: bankLogins.id, bankCode: bankLogins.bankCode, userId: bankLogins.userId })
    .from(bankLogins)
    .where(eq(bankLogins.loginKey, loginKey))
    .for('update');
  requireValid(row, 'stateUnreadable');
  requireValid(row.bankCode === bankCode, 'accountKeyMismatch');
  return { id: row.id, userId: row.userId };
}

async function enabledUserId(tx: Transaction, username: string | undefined): Promise<string | undefined> {
  if (username === undefined) return undefined;
  const [row] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.username, username), isNull(users.disabledAt)));
  return row?.id;
}

async function readFacts(tx: Transaction, owner: string | undefined): Promise<HolderFacts> {
  const anyUser = (await tx.select({ id: users.id }).from(users).limit(1)).length > 0;
  return { anyUser, owner, ownerId: anyUser ? await enabledUserId(tx, owner) : undefined };
}

export async function prepareLoginHolder(db: Database, login: HeldLogin, owner: string | undefined): Promise<HolderResult> {
  const username = owner?.toLowerCase();
  try {
    await db.transaction(async (tx) => {
      const row = await lockLogin(tx, login);
      if (row.userId !== null) return;
      const decision = decideHolder(await readFacts(tx, username));
      if (decision.kind === 'assign') {
        await tx.update(bankLogins).set({ userId: decision.userId, updatedAt: new Date() }).where(eq(bankLogins.id, row.id));
      } else if (decision.result !== 'ready') {
        throw new HolderRefused(decision.result);
      }
    });
    return 'ready';
  } catch (error) {
    if (error instanceof HolderRefused) return error.result;
    throw error;
  }
}
