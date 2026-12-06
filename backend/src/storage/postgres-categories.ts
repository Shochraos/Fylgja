import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import { type BuiltInCategory, maxCategoriesPerUser, transferCategory } from '../categories/category-rules';
import type { Database, Transaction } from './database';
import { hasPostgresError } from './postgres-errors';
import { requireReadCommitted } from './read-committed';
import { accountAccess, bookingCategories, bookings, categories, users } from './schema';
import { isUuid } from './uuid-text';

export interface CategoryRecord {
  readonly id: string;
  readonly name: string;
  readonly colour: number;
  readonly builtIn: BuiltInCategory | null;
}

export interface NewCategory {
  readonly name: string;
  readonly colour: number;
}

export interface CategoryChange {
  readonly name?: string;
  readonly colour?: number;
}

export type CreateResult = { readonly id: string } | 'categoryNameTaken' | 'categoryLimitReached';

export type UpdateResult = 'done' | 'notFound' | 'categoryBuiltIn' | 'categoryNameTaken';

export type RemoveCategoryResult = 'done' | 'notFound' | 'categoryBuiltIn';

export type AssignResult = 'done' | 'notFound';

const readCommitted = { isolationLevel: 'read committed' } as const;
const nameTaken = { sqlState: '23505', constraint: 'categories_user_name_unique' } as const;
const foreignKeyViolation = { sqlState: '23503' } as const;

type OwnedCategory = { readonly kind: 'owned' } | { readonly kind: 'notFound' | 'categoryBuiltIn' };

async function ensureTransfer(tx: Transaction, userId: string): Promise<void> {
  await tx.execute(sql`
    insert into ${categories} (user_id, name, colour, built_in)
    select ${users.id}, ${transferCategory.name}, ${transferCategory.colour}::integer, ${transferCategory.builtIn}
    from ${users} where ${users.id} = ${userId}
    on conflict do nothing`);
}

async function lockOwnedCategory(tx: Transaction, userId: string, id: string): Promise<OwnedCategory> {
  const [row] = await tx
    .select({ builtIn: categories.builtIn })
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, userId)))
    .for('update');
  if (row === undefined) return { kind: 'notFound' };
  return { kind: row.builtIn === null ? 'owned' : 'categoryBuiltIn' };
}

async function namedWrite<R>(tx: Transaction, write: (savepoint: Transaction) => Promise<R>): Promise<R | 'categoryNameTaken'> {
  try {
    return await tx.transaction(write);
  } catch (error) {
    if (hasPostgresError(error, nameTaken)) return 'categoryNameTaken';
    throw error;
  }
}

async function ownCategoryCount(tx: Transaction, userId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(categories)
    .where(and(eq(categories.userId, userId), isNull(categories.builtIn)));
  return row?.n ?? 0;
}

async function ownedBookingCount(tx: Transaction, userId: string, bookingIds: readonly string[]): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(bookings)
    .innerJoin(
      accountAccess,
      and(eq(accountAccess.accountId, bookings.accountId), eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner')),
    )
    .where(inArray(bookings.id, [...bookingIds]));
  return row?.n ?? 0;
}

async function hasCategory(tx: Transaction, userId: string, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, userId)));
  return row !== undefined;
}

export class PostgresCategories {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async list(userId: string): Promise<readonly CategoryRecord[]> {
    if (!isUuid(userId)) return [];
    return this.#db.transaction(async (tx) => {
      await ensureTransfer(tx, userId);
      return tx
        .select({ id: categories.id, name: categories.name, colour: categories.colour, builtIn: categories.builtIn })
        .from(categories)
        .where(eq(categories.userId, userId))
        .orderBy(sql`${categories.builtIn} is null`, sql`lower(${categories.name})`, asc(categories.id));
    }, readCommitted);
  }

  async create(userId: string, input: NewCategory): Promise<CreateResult> {
    requireValid(isUuid(userId), 'stateWriteFailed');
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      requireValid(user !== undefined, 'stateWriteFailed');
      await ensureTransfer(tx, userId);
      if ((await ownCategoryCount(tx, userId)) >= maxCategoriesPerUser) return 'categoryLimitReached';
      return namedWrite(tx, async (savepoint) => {
        const [row] = await savepoint
          .insert(categories)
          .values({ userId, name: input.name, colour: input.colour, builtIn: null })
          .returning({ id: categories.id });
        requireValid(row !== undefined, 'stateWriteFailed');
        return { id: row.id };
      });
    }, readCommitted);
  }

  async update(userId: string, id: string, change: CategoryChange): Promise<UpdateResult> {
    if (!isUuid(userId) || !isUuid(id)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      await ensureTransfer(tx, userId);
      const category = await lockOwnedCategory(tx, userId, id);
      if (category.kind !== 'owned') return category.kind;
      const values = {
        ...(change.name === undefined ? {} : { name: change.name }),
        ...(change.colour === undefined ? {} : { colour: change.colour }),
      };
      if (Object.keys(values).length === 0) return 'done';
      return namedWrite(tx, async (savepoint) => {
        await savepoint
          .update(categories)
          .set(values)
          .where(and(eq(categories.id, id), eq(categories.userId, userId)));
        return 'done' as const;
      });
    }, readCommitted);
  }

  async remove(userId: string, id: string): Promise<RemoveCategoryResult> {
    if (!isUuid(userId) || !isUuid(id)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      await ensureTransfer(tx, userId);
      const category = await lockOwnedCategory(tx, userId, id);
      if (category.kind !== 'owned') return category.kind;
      await tx.delete(categories).where(and(eq(categories.id, id), eq(categories.userId, userId)));
      return 'done';
    }, readCommitted);
  }

  async assign(userId: string, bookingIds: readonly string[], categoryId: string | null): Promise<AssignResult> {
    if (!isUuid(userId) || (categoryId !== null && !isUuid(categoryId))) return 'notFound';
    const ids = [...new Set(bookingIds)];
    try {
      return await this.#db.transaction(async (tx) => {
        await ensureTransfer(tx, userId);
        if (categoryId !== null && !(await hasCategory(tx, userId, categoryId))) return 'notFound';
        if ((await ownedBookingCount(tx, userId, ids)) !== ids.length) return 'notFound';
        if (categoryId === null) {
          await tx.delete(bookingCategories).where(and(eq(bookingCategories.userId, userId), inArray(bookingCategories.bookingId, ids)));
          return 'done';
        }
        await tx
          .insert(bookingCategories)
          .values(ids.map((bookingId) => ({ userId, bookingId, categoryId })))
          .onConflictDoUpdate({
            target: [bookingCategories.userId, bookingCategories.bookingId],
            set: { categoryId: sql`excluded.category_id` },
          });
        return 'done';
      }, readCommitted);
    } catch (error) {
      if (hasPostgresError(error, foreignKeyViolation)) return 'notFound';
      throw error;
    }
  }
}
