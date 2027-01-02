import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { accountKinds } from '../banking/account-kind';
import { bankKinds, entryKinds } from '../banking/listed-entry';
import { readKinds } from '../banking/read-kind';
import { runKinds } from '../banking/run-kind';
import { builtInCategories, colourPattern } from '../categories/category-rules';
import { assignmentSources, sortingModels } from '../categories/sorting-kinds';
import { maxPathReplays, pathDays } from '../forecast/balance-path';
import { eventRepeats, spendingBasisChoices } from '../forecast/forecast-types';
import { recurringChoices } from '../forecast/recurring-choices';
import { goalKinds, maxGoalAmount, tagSources } from '../goals/goal-kinds';
import { manualAccountKinds } from '../manual-accounts/manual-account-kind';
import { maxAmountMagnitude } from '../manual-accounts/manual-limits';
import { colourSchemes, locales, startPages, themes, weekStarts } from '../preferences/preference-values';
import { viewPages } from '../preferences/view-pages';
import { photoMaximumBytes } from '../profile/photo-data';
import { photoContentTypes } from '../profile/photo-format';

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => 'bytea',
});

const jsonbValue = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => 'jsonb',
});

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const day = (name: string) => date(name, { mode: 'string' });
const runId = (name: string) => bigint(name, { mode: 'number' });

function quotedList(values: readonly string[]) {
  return sql.raw(values.map((value) => `'${value}'`).join(', '));
}

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash'),
  isAdmin: boolean('is_admin').notNull().default(false),
  disabledAt: timestamptz('disabled_at'),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  createdAt: timestamptz('created_at').notNull(),
  updatedAt: timestamptz('updated_at').notNull(),
  passwordChangedAt: timestamptz('password_changed_at'),
});

export const userIdentities = pgTable(
  'user_identities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [unique('user_identities_issuer_subject_unique').on(table.issuer, table.subject)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenHash: bytea('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamptz('created_at').notNull(),
    lastSeenAt: timestamptz('last_seen_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (table) => [index('sessions_user_id_idx').on(table.userId)],
);

export const oidcFlows = pgTable(
  'oidc_flows',
  {
    stateHash: bytea('state_hash').primaryKey(),
    browserBindingHash: bytea('browser_binding_hash').notNull(),
    nonce: text('nonce').notNull(),
    codeVerifier: text('code_verifier').notNull(),
    purpose: text('purpose', { enum: ['signIn', 'link'] }).notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (table) => [
    check('oidc_flows_purpose_check', sql`${table.purpose} in ('signIn', 'link')`),
    index('oidc_flows_expires_at_idx').on(table.expiresAt),
  ],
);

export const bankLogins = pgTable(
  'bank_logins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    loginKey: text('login_key').notNull().unique(),
    bankCode: char('bank_code', { length: 8 }).notNull(),
    authHalted: boolean('auth_halted').notNull().default(false),
    sessionCiphertext: bytea('session_ciphertext'),
    runStartedAt: timestamptz('run_started_at'),
    updatedAt: timestamptz('updated_at').notNull(),
    userId: uuid('user_id').references(() => users.id),
    label: text('label').notNull().default('ING'),
    credentialsCiphertext: bytea('credentials_ciphertext'),
    approvalNeededAt: timestamptz('approval_needed_at'),
    lastRunKind: text('last_run_kind', { enum: runKinds }),
    lastRunStartedAt: timestamptz('last_run_started_at'),
    lastRunFinishedAt: timestamptz('last_run_finished_at'),
    lastRunResult: text('last_run_result'),
    lastRunReason: text('last_run_reason'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    webSignInConfirmedAt: timestamptz('web_sign_in_confirmed_at'),
    syncEnabled: boolean('sync_enabled').notNull().default(false),
    syncTime: text('sync_time').notNull().default('06:00'),
  },
  (table) => [
    check('bank_logins_last_run_kind_check', sql`${table.lastRunKind} in (${quotedList(runKinds)})`),
    check('bank_logins_sync_time_check', sql`${table.syncTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    index('bank_logins_user_id_idx').on(table.userId),
  ],
);

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountKey: text('account_key').notNull().unique(),
    bankCode: char('bank_code', { length: 8 }).notNull(),
    iban: text('iban').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    createdAt: timestamptz('created_at').notNull(),
    loginId: uuid('login_id').references(() => bankLogins.id),
    displayName: text('display_name'),
    kind: text('kind', { enum: accountKinds }),
  },
  (table) => [check('accounts_kind_check', sql`${table.kind} in (${quotedList(accountKinds)})`)],
);

export const bankLoginListing = pgTable(
  'bank_login_listing',
  {
    loginId: uuid('login_id')
      .notNull()
      .references(() => bankLogins.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    entryKind: text('entry_kind', { enum: entryKinds }).notNull(),
    iban: text('iban'),
    depotNumber: text('depot_number'),
    currency: char('currency', { length: 3 }),
    bankKind: text('bank_kind', { enum: bankKinds }),
    supported: boolean('supported').notNull(),
    listedAt: timestamptz('listed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.loginId, table.position] }),
    check('bank_login_listing_position_check', sql`${table.position} >= 1`),
    check('bank_login_listing_entry_kind_check', sql`${table.entryKind} in (${quotedList(entryKinds)})`),
    check('bank_login_listing_bank_kind_check', sql`${table.bankKind} in (${quotedList(bankKinds)})`),
    check(
      'bank_login_listing_entry_check',
      sql`(${table.entryKind} = 'account' and ${table.iban} is not null and ${table.depotNumber} is null) or (${table.entryKind} = 'depot' and ${table.depotNumber} is not null)`,
    ),
  ],
);

export const syncRuns = pgTable(
  'sync_runs',
  {
    id: runId('id').primaryKey().generatedAlwaysAsIdentity(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    kind: text('kind', { enum: readKinds }).notNull().default('sync'),
    startedAt: timestamptz('started_at').notNull(),
    finishedAt: timestamptz('finished_at'),
    windowFrom: day('window_from').notNull(),
    windowTo: day('window_to').notNull(),
    result: text('result'),
    reason: text('reason'),
    added: integer('added'),
  },
  (table) => [check('sync_runs_kind_check', sql`${table.kind} in (${quotedList(readKinds)})`)],
);

export const bookings = pgTable(
  'bookings',
  {
    id: text('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    bookingDate: day('booking_date').notNull(),
    valueDate: day('value_date').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    entryStatus: text('entry_status', { enum: ['booked'] }).notNull(),
    description: text('description'),
    bankReference: text('bank_reference'),
    counterparty: text('counterparty'),
    matchKey: text('match_key').notNull(),
    occurrence: integer('occurrence').notNull(),
    textDigest: text('text_digest').notNull(),
    referenceDigest: text('reference_digest'),
    firstSeenRun: runId('first_seen_run')
      .notNull()
      .references(() => syncRuns.id),
    lastSeenRun: runId('last_seen_run')
      .notNull()
      .references(() => syncRuns.id),
    firstSeenAt: timestamptz('first_seen_at').notNull(),
  },
  (table) => [
    check('bookings_entry_status_check', sql`${table.entryStatus} in ('booked')`),
    unique('bookings_account_match_occurrence_unique').on(table.accountId, table.matchKey, table.occurrence),
    index('bookings_account_booking_date_idx').on(table.accountId, table.bookingDate),
  ],
);

export const balanceSnapshots = pgTable(
  'balance_snapshots',
  {
    id: runId('id').primaryKey().generatedAlwaysAsIdentity(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    kind: text('kind', { enum: ['booked'] }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    observedAt: timestamptz('observed_at').notNull(),
    syncRunId: runId('sync_run_id')
      .notNull()
      .references(() => syncRuns.id),
  },
  (table) => [check('balance_snapshots_kind_check', sql`${table.kind} in ('booked')`)],
);

export const pendingBookings = pgTable(
  'pending_bookings',
  {
    id: runId('id').primaryKey().generatedAlwaysAsIdentity(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    syncRunId: runId('sync_run_id')
      .notNull()
      .references(() => syncRuns.id),
    position: integer('position').notNull(),
    bookingDate: day('booking_date'),
    valueDate: day('value_date'),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    description: text('description'),
    bankReference: text('bank_reference'),
  },
  (table) => [
    check('pending_bookings_date_check', sql`${table.bookingDate} is not null or ${table.valueDate} is not null`),
    check('pending_bookings_position_check', sql`${table.position} >= 1`),
    unique('pending_bookings_account_position_unique').on(table.accountId, table.position),
  ],
);

export const closingBalances = pgTable(
  'closing_balances',
  {
    id: runId('id').primaryKey().generatedAlwaysAsIdentity(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    syncRunId: runId('sync_run_id')
      .notNull()
      .unique()
      .references(() => syncRuns.id),
    day: day('day').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
  },
  (table) => [index('closing_balances_account_day_idx').on(table.accountId, table.day)],
);

export const syncState = pgTable('sync_state', {
  accountId: uuid('account_id')
    .primaryKey()
    .references(() => accounts.id),
  windowFrom: day('window_from'),
  windowTo: day('window_to'),
  through: day('through'),
  updatedAt: timestamptz('updated_at').notNull(),
});

export const depots = pgTable('depots', {
  id: uuid('id').primaryKey().defaultRandom(),
  depotKey: text('depot_key').notNull().unique(),
  bankCode: char('bank_code', { length: 8 }).notNull(),
  depotNumber: text('depot_number').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  loginId: uuid('login_id')
    .notNull()
    .references(() => bankLogins.id),
  displayName: text('display_name'),
  lastRunAt: timestamptz('last_run_at'),
  lastResult: text('last_result'),
  lastReason: text('last_reason'),
});

export const accountAccess = pgTable(
  'account_access',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'viewer'] }).notNull(),
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
    grantedAt: timestamptz('granted_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.userId] }),
    check('account_access_role_check', sql`${table.role} in ('owner', 'viewer')`),
    index('account_access_user_id_idx').on(table.userId),
  ],
);

export const depotAccess = pgTable(
  'depot_access',
  {
    depotId: uuid('depot_id')
      .notNull()
      .references(() => depots.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'viewer'] }).notNull(),
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
    grantedAt: timestamptz('granted_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.depotId, table.userId] }),
    check('depot_access_role_check', sql`${table.role} in ('owner', 'viewer')`),
    index('depot_access_user_id_idx').on(table.userId),
  ],
);

export const depotStatements = pgTable(
  'depot_statements',
  {
    id: runId('id').primaryKey().generatedAlwaysAsIdentity(),
    depotId: uuid('depot_id')
      .notNull()
      .references(() => depots.id),
    statementDate: day('statement_date').notNull(),
    observedAt: timestamptz('observed_at').notNull(),
    totalMinor: bigint('total_minor', { mode: 'bigint' }),
    totalCurrency: char('total_currency', { length: 3 }),
    holdingCount: integer('holding_count').notNull(),
  },
  (table) => [
    check('depot_statements_total_check', sql`(${table.totalMinor} is null) = (${table.totalCurrency} is null)`),
    check('depot_statements_count_check', sql`${table.holdingCount} >= 0`),
  ],
);

export const depotHoldings = pgTable(
  'depot_holdings',
  {
    id: runId('id').primaryKey().generatedAlwaysAsIdentity(),
    statementId: runId('statement_id')
      .notNull()
      .references(() => depotStatements.id),
    position: integer('position').notNull(),
    isin: text('isin'),
    wkn: text('wkn'),
    name: text('name'),
    quantity: numeric('quantity').notNull(),
    quantityKind: text('quantity_kind', { enum: ['units', 'nominal'] }).notNull(),
    price: numeric('price'),
    priceKind: text('price_kind', { enum: ['amount', 'percent'] }),
    priceCurrency: char('price_currency', { length: 3 }),
    priceDate: day('price_date'),
    valueMinor: bigint('value_minor', { mode: 'bigint' }),
    valueCurrency: char('value_currency', { length: 3 }),
    acquisitionPrice: numeric('acquisition_price'),
    acquisitionCurrency: char('acquisition_currency', { length: 3 }),
  },
  (table) => [
    check('depot_holdings_identity_check', sql`${table.isin} is not null or ${table.wkn} is not null`),
    check('depot_holdings_position_check', sql`${table.position} >= 1`),
    check('depot_holdings_quantity_kind_check', sql`${table.quantityKind} in ('units', 'nominal')`),
    check(
      'depot_holdings_price_check',
      sql`(${table.price} is null and ${table.priceKind} is null and ${table.priceCurrency} is null) or (${table.price} is not null and ${table.priceKind} is not null and ${table.priceKind} = 'amount' and ${table.priceCurrency} is not null) or (${table.price} is not null and ${table.priceKind} is not null and ${table.priceKind} = 'percent' and ${table.priceCurrency} is null)`,
    ),
    check('depot_holdings_value_check', sql`(${table.valueMinor} is null) = (${table.valueCurrency} is null)`),
    check('depot_holdings_acquisition_check', sql`(${table.acquisitionPrice} is null) = (${table.acquisitionCurrency} is null)`),
    unique('depot_holdings_statement_position_unique').on(table.statementId, table.position),
  ],
);

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    colour: text('colour').notNull(),
    builtIn: text('built_in', { enum: builtInCategories }),
  },
  (table) => [
    check('categories_colour_check', sql`${table.colour} ~ ${sql.raw(`'${colourPattern.source}'`)}`),
    check('categories_built_in_check', sql`${table.builtIn} in (${quotedList(builtInCategories)})`),
    uniqueIndex('categories_user_name_unique').on(table.userId, sql`lower(${table.name})`),
    unique('categories_user_built_in_unique').on(table.userId, table.builtIn),
    unique('categories_id_user_unique').on(table.id, table.userId),
  ],
);

export const bookingCategories = pgTable(
  'booking_categories',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookingId: text('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').notNull(),
    source: text('source', { enum: assignmentSources }).notNull().default('user'),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.bookingId] }),
    check('booking_categories_source_check', sql`${table.source} in (${quotedList(assignmentSources)})`),
    foreignKey({
      name: 'booking_categories_category_fk',
      columns: [table.categoryId, table.userId],
      foreignColumns: [categories.id, categories.userId],
    }).onDelete('cascade'),
    index('booking_categories_category_id_idx').on(table.categoryId),
    index('booking_categories_booking_id_idx').on(table.bookingId),
  ],
);

export const categorySuggestions = pgTable(
  'category_suggestions',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookingId: text('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.bookingId] }),
    foreignKey({
      name: 'category_suggestions_category_fk',
      columns: [table.categoryId, table.userId],
      foreignColumns: [categories.id, categories.userId],
    }).onDelete('cascade'),
    index('category_suggestions_category_id_idx').on(table.categoryId),
    index('category_suggestions_booking_id_idx').on(table.bookingId),
  ],
);

/** The bookings whose automatic category the user changed or removed, which get none again. */
export const categoryRefusals = pgTable(
  'category_refusals',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookingId: text('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.bookingId] }), index('category_refusals_booking_id_idx').on(table.bookingId)],
);

/** The user's switch for automatic categories and the outcome of their last run. No row means switched on and never run. */
export const categorySorting = pgTable(
  'category_sorting',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(true),
    ranAt: timestamptz('ran_at'),
    model: text('model', { enum: sortingModels }),
    setCount: integer('set_count').notNull().default(0),
    suggestedCount: integer('suggested_count').notNull().default(0),
  },
  (table) => [check('category_sorting_model_check', sql`${table.model} in (${quotedList(sortingModels)})`)],
);

const maxAmount = sql.raw(String(maxAmountMagnitude));

export const manualBanks = pgTable(
  'manual_banks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [index('manual_banks_user_id_idx').on(table.userId)],
);

export const manualAccounts = pgTable(
  'manual_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bankId: uuid('bank_id').references(() => manualBanks.id, { onDelete: 'cascade' }),
    displayName: text('display_name').notNull(),
    kind: text('kind', { enum: manualAccountKinds }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    check('manual_accounts_kind_check', sql`${table.kind} in (${quotedList(manualAccountKinds)})`),
    check('manual_accounts_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
    index('manual_accounts_bank_id_idx').on(table.bankId),
  ],
);

export const manualAccountAccess = pgTable(
  'manual_account_access',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => manualAccounts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'viewer'] }).notNull(),
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
    grantedAt: timestamptz('granted_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.userId] }),
    check('manual_account_access_role_check', sql`${table.role} in ('owner', 'viewer')`),
    index('manual_account_access_user_id_idx').on(table.userId),
  ],
);

export const manualEntries = pgTable(
  'manual_entries',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => manualAccounts.id, { onDelete: 'cascade' }),
    day: day('day').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    paidInMinor: bigint('paid_in_minor', { mode: 'bigint' }),
    enteredAt: timestamptz('entered_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.day] }),
    check('manual_entries_amount_check', sql`${table.amountMinor} between -${maxAmount} and ${maxAmount}`),
    check('manual_entries_paid_in_check', sql`${table.paidInMinor} is null or ${table.paidInMinor} between 0 and ${maxAmount}`),
  ],
);

export const userPreferences = pgTable(
  'user_preferences',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    weekStart: text('week_start').notNull(),
    theme: text('theme').notNull(),
    colourScheme: text('colour_scheme').notNull(),
    startPage: text('start_page').notNull(),
    hideAmounts: boolean('hide_amounts').notNull(),
    compactTables: boolean('compact_tables').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    check('user_preferences_locale_check', sql`${table.locale} in (${quotedList(locales)})`),
    check('user_preferences_week_start_check', sql`${table.weekStart} in (${quotedList(weekStarts)})`),
    check('user_preferences_theme_check', sql`${table.theme} in (${quotedList(themes)})`),
    check('user_preferences_colour_scheme_check', sql`${table.colourScheme} in (${quotedList(colourSchemes)})`),
    check('user_preferences_start_page_check', sql`${table.startPage} in (${quotedList(startPages)})`),
  ],
);

export const userViewOptions = pgTable(
  'user_view_options',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    page: text('page').notNull(),
    options: jsonbValue('options').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.page] }),
    check('user_view_options_page_check', sql`${table.page} in (${quotedList(viewPages)})`),
  ],
);

export const userPhotos = pgTable(
  'user_photos',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    contentType: text('content_type').notNull(),
    bytes: bytea('bytes').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (table) => [
    check('user_photos_content_type_check', sql`${table.contentType} in (${quotedList(photoContentTypes)})`),
    check('user_photos_bytes_check', sql`octet_length(${table.bytes}) between 1 and ${sql.raw(String(photoMaximumBytes))}`),
  ],
);

export const plannedEvents = pgTable(
  'planned_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    day: day('day').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    repeat: text('repeat', { enum: eventRepeats }).notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    check('planned_events_repeat_check', sql`${table.repeat} in (${quotedList(eventRepeats)})`),
    index('planned_events_user_id_idx').on(table.userId),
  ],
);

export const forecastAssumptions = pgTable(
  'forecast_assumptions',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    spendingBasis: text('spending_basis', { enum: spendingBasisChoices }).notNull(),
    monthlyIncomeMinor: bigint('monthly_income_minor', { mode: 'bigint' }),
    investmentReturn: numeric('investment_return').notNull(),
    cashWarningMinor: bigint('cash_warning_minor', { mode: 'bigint' }),
  },
  (table) => [check('forecast_assumptions_spending_basis_check', sql`${table.spendingBasis} in (${quotedList(spendingBasisChoices)})`)],
);

const allPathDays = sql.raw(String(pathDays));

/** The newest cash forecast of the model for each user: per day after `through`, the change of their cash accounts' balance since then. */
export const balanceForecasts = pgTable(
  'balance_forecasts',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountsKey: text('accounts_key').notNull(),
    model: text('model').notNull(),
    madeAt: timestamptz('made_at').notNull(),
    historyFrom: day('history_from').notNull(),
    through: day('through').notNull(),
    lowMinor: bigint('low_minor', { mode: 'bigint' }).array().notNull(),
    middleMinor: bigint('middle_minor', { mode: 'bigint' }).array().notNull(),
    highMinor: bigint('high_minor', { mode: 'bigint' }).array().notNull(),
    missCount: integer('miss_count').notNull(),
    missMinor: bigint('miss_minor', { mode: 'bigint' }),
  },
  (table) => [
    check('balance_forecasts_low_check', sql`cardinality(${table.lowMinor}) = ${allPathDays}`),
    check('balance_forecasts_middle_check', sql`cardinality(${table.middleMinor}) = ${allPathDays}`),
    check('balance_forecasts_high_check', sql`cardinality(${table.highMinor}) = ${allPathDays}`),
    check('balance_forecasts_miss_count_check', sql`${table.missCount} between 0 and ${sql.raw(String(maxPathReplays))}`),
    check('balance_forecasts_miss_check', sql`(${table.missCount} = 0) = (${table.missMinor} is null)`),
  ],
);

/** What the user said about detected monthly payments. The payment ID is the hash that the forecast answers. */
export const recurringPaymentChoices = pgTable(
  'recurring_choices',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    paymentId: text('payment_id').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    choice: text('choice', { enum: recurringChoices }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.paymentId] }),
    check('recurring_choices_choice_check', sql`${table.choice} in (${quotedList(recurringChoices)})`),
    index('recurring_choices_account_id_idx').on(table.accountId),
  ],
);

const maxGoal = sql.raw(String(maxGoalAmount));

export const savingsGoals = pgTable(
  'savings_goals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    targetMinor: bigint('target_minor', { mode: 'bigint' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    targetDay: day('target_day'),
    kind: text('kind', { enum: goalKinds }).notNull(),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'set null' }),
    manualAccountId: uuid('manual_account_id').references(() => manualAccounts.id, { onDelete: 'set null' }),
    startingMinor: bigint('starting_minor', { mode: 'bigint' }).notNull(),
    createdDay: day('created_day').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    archivedAt: timestamptz('archived_at'),
  },
  (table) => [
    check('savings_goals_target_check', sql`${table.targetMinor} between 1 and ${maxGoal}`),
    check('savings_goals_starting_check', sql`${table.startingMinor} between 0 and ${maxGoal}`),
    check(
      'savings_goals_kind_check',
      sql`(${table.kind} = 'balance' and ${table.startingMinor} = 0 and (${table.accountId} is null or ${table.manualAccountId} is null)) or (${table.kind} = 'account' and ${table.manualAccountId} is null) or (${table.kind} = 'elsewhere' and ${table.accountId} is null and ${table.manualAccountId} is null)`,
    ),
    unique('savings_goals_id_user_unique').on(table.id, table.userId),
    index('savings_goals_user_id_idx').on(table.userId),
  ],
);

export const goalBookings = pgTable(
  'goal_bookings',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookingId: text('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id').notNull(),
    source: text('source', { enum: tagSources }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.bookingId] }),
    foreignKey({
      name: 'goal_bookings_goal_fk',
      columns: [table.goalId, table.userId],
      foreignColumns: [savingsGoals.id, savingsGoals.userId],
    }).onDelete('cascade'),
    check('goal_bookings_source_check', sql`${table.source} in (${quotedList(tagSources)})`),
    index('goal_bookings_goal_id_idx').on(table.goalId),
    index('goal_bookings_booking_id_idx').on(table.bookingId),
  ],
);

export const goalRejections = pgTable(
  'goal_rejections',
  {
    goalId: uuid('goal_id').notNull(),
    bookingId: text('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.goalId, table.bookingId] }),
    foreignKey({
      name: 'goal_rejections_goal_fk',
      columns: [table.goalId, table.userId],
      foreignColumns: [savingsGoals.id, savingsGoals.userId],
    }).onDelete('cascade'),
    index('goal_rejections_booking_id_idx').on(table.bookingId),
  ],
);
