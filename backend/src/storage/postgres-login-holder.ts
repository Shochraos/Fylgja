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
  readonly held: boolean;
  readonly anyUser: boolean;
  readonly owner: string | undefined;
  readonly ownerId: string | undefined;
}

type HolderDecision = { readonly kind: 'keep'; readonly result: HolderResult } | { readonly kind: 'assign'; readonly userId: string };

function decideHolder({ held, anyUser, owner, ownerId }: HolderFacts): HolderDecision {
  if (held) return { kind: 'keep', result: 'ready' };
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
    .select({ id: bankLogins.id, userId: bankLogins.userId })
    .from(bankLogins)
    .where(eq(bankLogins.loginKey, loginKey))
    .for('update');
  requireValid(row, 'stateUnreadable');
  return row;
}

async function enabledUserId(tx: Transaction, username: string | undefined): Promise<string | undefined> {
  if (username === undefined) return undefined;
  const [row] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.username, username), isNull(users.disabledAt)));
  return row?.id;
}

async function readFacts(tx: Transaction, held: boolean, owner: string | undefined): Promise<HolderFacts> {
  if (held) return { held, anyUser: true, owner, ownerId: undefined };
  const anyUser = (await tx.select({ id: users.id }).from(users).limit(1)).length > 0;
  return { held, anyUser, owner, ownerId: anyUser ? await enabledUserId(tx, owner) : undefined };
}

export async function prepareLoginHolder(db: Database, login: HeldLogin, owner: string | undefined): Promise<HolderResult> {
  const username = owner?.toLowerCase();
  try {
    await db.transaction(async (tx) => {
      const row = await lockLogin(tx, login);
      const decision = decideHolder(await readFacts(tx, row.userId !== null, username));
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
