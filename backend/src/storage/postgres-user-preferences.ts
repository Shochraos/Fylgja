import { eq } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import {
  colourSchemes,
  defaultPreferences,
  locales,
  type Preferences,
  startPages,
  themes,
  weekStarts,
} from '../preferences/preference-values';
import type { Database } from './database';
import { hasPostgresError } from './postgres-errors';
import { requireReadCommitted } from './read-committed';
import { userPreferences } from './schema';

const readCommitted = { isolationLevel: 'read committed' } as const;
const missingUser = { sqlState: '23503', constraint: 'user_preferences_user_id_users_id_fk' } as const;

const preferenceColumns = {
  locale: userPreferences.locale,
  weekStart: userPreferences.weekStart,
  theme: userPreferences.theme,
  colourScheme: userPreferences.colourScheme,
  startPage: userPreferences.startPage,
  hideAmounts: userPreferences.hideAmounts,
  compactTables: userPreferences.compactTables,
};

type StoredRow = { readonly [K in keyof Preferences]: Preferences[K] extends boolean ? boolean : string };

function storedValue<T extends string>(allowed: readonly T[], stored: string): T {
  const value = allowed.find((candidate) => candidate === stored);
  requireValid(value !== undefined, 'stateUnreadable');
  return value;
}

function preferencesOf(row: StoredRow): Preferences {
  return {
    locale: storedValue(locales, row.locale),
    weekStart: storedValue(weekStarts, row.weekStart),
    theme: storedValue(themes, row.theme),
    colourScheme: storedValue(colourSchemes, row.colourScheme),
    startPage: storedValue(startPages, row.startPage),
    hideAmounts: row.hideAmounts,
    compactTables: row.compactTables,
  };
}

function knownFields(change: Partial<Preferences>): Partial<Preferences> {
  const { locale, weekStart, theme, colourScheme, startPage, hideAmounts, compactTables } = change;
  return {
    ...(locale === undefined ? {} : { locale }),
    ...(weekStart === undefined ? {} : { weekStart }),
    ...(theme === undefined ? {} : { theme }),
    ...(colourScheme === undefined ? {} : { colourScheme }),
    ...(startPage === undefined ? {} : { startPage }),
    ...(hideAmounts === undefined ? {} : { hideAmounts }),
    ...(compactTables === undefined ? {} : { compactTables }),
  };
}

export class PostgresUserPreferences {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async read(userId: string): Promise<Preferences> {
    const [row] = await this.#db.select(preferenceColumns).from(userPreferences).where(eq(userPreferences.userId, userId.toLowerCase()));
    return row === undefined ? defaultPreferences : preferencesOf(row);
  }

  async change(userId: string, change: Partial<Preferences>, now: Date): Promise<Preferences | 'userMissing'> {
    const known = knownFields(change);
    try {
      return await this.#db.transaction(async (tx) => {
        await requireReadCommitted(tx);
        const [row] = await tx
          .insert(userPreferences)
          .values({ ...defaultPreferences, ...known, userId: userId.toLowerCase(), updatedAt: now })
          .onConflictDoUpdate({ target: userPreferences.userId, set: { ...known, updatedAt: now } })
          .returning(preferenceColumns);
        requireValid(row, 'stateWriteFailed');
        return preferencesOf(row);
      }, readCommitted);
    } catch (error) {
      if (hasPostgresError(error, missingUser)) return 'userMissing';
      throw error;
    }
  }
}
