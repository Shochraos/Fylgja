import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import { type BuiltInCategory, maxCategoriesPerUser, transferCategory } from '../categories/category-rules';
import type { Database, Transaction } from './database';
import { lockCategoryAssignments } from './postgres-assignment-locks';
import { lockBookingOwnership, lockOwnedBookings } from './postgres-booking-locks';
import { hasPostgresError } from './postgres-errors';
import { requireReadCommitted } from './read-committed';
import { bookingCategories, categories, users } from './schema';
import { isUuid } from './uuid-text';

export interface CategoryRecord {
  readonly id: string;
  readonly name: string;
  readonly hue: number;
  readonly builtIn: BuiltInCategory | null;
}

export interface NewCategory {
  readonly name: string;
  readonly hue: number;
}

export interface CategoryChange {
  readonly name?: string;
  readonly hue?: number;
}

export type CreateResult = { readonly id: string } | 'categoryNameTaken' | 'categoryLimitReached';

export type UpdateResult = 'done' | 'notFound' | 'categoryBuiltIn' | 'categoryNameTaken';

export type RemoveCategoryResult = 'done' | 'notFound' | 'categoryBuiltIn';

export type AssignResult = 'done' | 'notFound';

const readCommitted = { isolationLevel: 'read committed' } as const;
const nameTaken = { sqlState: '23505', constraint: 'categories_user_name_unique' } as const;
const foreignKeyViolation = { sqlState: '23503' } as const;

type OwnedCategory = { readonly kind: 'owned' } | { readonly kind: 'notFound' | 'categoryBuiltIn' };

type UserLock = 'key share' | 'no key update';

async function openUser(tx: Transaction, userId: string, strength: UserLock): Promise<boolean> {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for(strength);
  if (user === undefined) return false;
  await tx
    .insert(categories)
    .values({ userId, name: transferCategory.name, hue: transferCategory.hue, builtIn: transferCategory.builtIn })
    .onConflictDoNothing();
  return true;
}

async function lockOwnedCategory(
  tx: Transaction,
  userId: string,
  id: string,
  strength: 'update' | 'no key update',
): Promise<OwnedCategory> {
  const [row] = await tx
    .select({ builtIn: categories.builtIn })
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, userId)))
    .for(strength);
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

async function lockAssignments(tx: Transaction, userId: string, bookingIds: readonly string[]): Promise<void> {
  await tx
    .select({ id: bookingCategories.bookingId })
    .from(bookingCategories)
    .where(and(eq(bookingCategories.userId, userId), inArray(bookingCategories.bookingId, [...bookingIds])))
    .orderBy(asc(bookingCategories.bookingId))
    .for('update');
}

async function lockCategory(tx: Transaction, userId: string, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, userId)))
    .for('key share');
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
      if (!(await openUser(tx, userId, 'key share'))) return [];
      return tx
        .select({ id: categories.id, name: categories.name, hue: categories.hue, builtIn: categories.builtIn })
        .from(categories)
        .where(eq(categories.userId, userId))
        .orderBy(sql`${categories.builtIn} is null`, sql`lower(${categories.name})`, asc(categories.id));
    }, readCommitted);
  }

  async create(userId: string, input: NewCategory): Promise<CreateResult> {
    requireValid(isUuid(userId), 'stateWriteFailed');
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      requireValid(await openUser(tx, userId, 'no key update'), 'stateWriteFailed');
      if ((await ownCategoryCount(tx, userId)) >= maxCategoriesPerUser) return 'categoryLimitReached';
      return namedWrite(tx, async (savepoint) => {
        const [row] = await savepoint
          .insert(categories)
          .values({ userId, name: input.name, hue: input.hue, builtIn: null })
          .returning({ id: categories.id });
        requireValid(row !== undefined, 'stateWriteFailed');
        return { id: row.id };
      });
    }, readCommitted);
  }

  async update(userId: string, id: string, change: CategoryChange): Promise<UpdateResult> {
    if (!isUuid(userId) || !isUuid(id)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      if (!(await openUser(tx, userId, 'key share'))) return 'notFound';
      const category = await lockOwnedCategory(tx, userId, id, 'no key update');
      if (category.kind !== 'owned') return category.kind;
      const values = {
        ...(change.name === undefined ? {} : { name: change.name }),
        ...(change.hue === undefined ? {} : { hue: change.hue }),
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
      if (!(await openUser(tx, userId, 'key share'))) return 'notFound';
      const category = await lockOwnedCategory(tx, userId, id, 'update');
      if (category.kind !== 'owned') return category.kind;
      await lockCategoryAssignments(tx, userId, id);
      await tx.delete(categories).where(and(eq(categories.id, id), eq(categories.userId, userId)));
      return 'done';
    }, readCommitted);
  }

  async assign(userId: string, bookingIds: readonly string[], categoryId: string | null): Promise<AssignResult> {
    if (!isUuid(userId) || (categoryId !== null && !isUuid(categoryId))) return 'notFound';
    const ids = [...new Set(bookingIds)].sort();
    if (ids.length === 0) return 'notFound';
    try {
      return await this.#db.transaction(async (tx) => {
        // Runs the user's assignments one after another, so that a share change or a removal waits for one of them at most.
        if (!(await openUser(tx, userId, 'no key update'))) return 'notFound';
        if (categoryId !== null && !(await lockCategory(tx, userId, categoryId))) return 'notFound';
        await lockBookingOwnership(tx, userId, ids);
        if ((await lockOwnedBookings(tx, userId, ids)).length !== ids.length) return 'notFound';
        await lockAssignments(tx, userId, ids);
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
