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
import { requireReadCommitted } from './read-committed';
import { userPreferences } from './schema';

const readCommitted = { isolationLevel: 'read committed' } as const;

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

function oneOf<T extends string>(allowed: readonly T[], stored: string, fallback: T): T {
  return allowed.find((value) => value === stored) ?? fallback;
}

function preferencesOf(row: StoredRow): Preferences {
  return {
    locale: oneOf(locales, row.locale, defaultPreferences.locale),
    weekStart: oneOf(weekStarts, row.weekStart, defaultPreferences.weekStart),
    theme: oneOf(themes, row.theme, defaultPreferences.theme),
    colourScheme: oneOf(colourSchemes, row.colourScheme, defaultPreferences.colourScheme),
    startPage: oneOf(startPages, row.startPage, defaultPreferences.startPage),
    hideAmounts: row.hideAmounts,
    compactTables: row.compactTables,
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

  change(userId: string, change: Partial<Preferences>, now: Date): Promise<Preferences> {
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const [row] = await tx
        .insert(userPreferences)
        .values({ ...defaultPreferences, ...change, userId: userId.toLowerCase(), updatedAt: now })
        .onConflictDoUpdate({ target: userPreferences.userId, set: { ...change, updatedAt: now } })
        .returning(preferenceColumns);
      requireValid(row, 'stateWriteFailed');
      return preferencesOf(row);
    }, readCommitted);
  }
}
