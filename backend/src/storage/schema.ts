import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  customType,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => 'bytea',
});

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const day = (name: string) => date(name, { mode: 'string' });
const runId = (name: string) => bigint(name, { mode: 'number' });

export const bankLogins = pgTable('bank_logins', {
  id: uuid('id').primaryKey().defaultRandom(),
  loginKey: text('login_key').notNull().unique(),
  bankCode: char('bank_code', { length: 8 }).notNull(),
  authHalted: boolean('auth_halted').notNull().default(false),
  sessionCiphertext: bytea('session_ciphertext'),
  runStartedAt: timestamptz('run_started_at'),
  updatedAt: timestamptz('updated_at').notNull(),
});

export const accounts = pgTable('accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  accountKey: text('account_key').notNull().unique(),
  bankCode: char('bank_code', { length: 8 }).notNull(),
  iban: text('iban').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  createdAt: timestamptz('created_at').notNull(),
  loginId: uuid('login_id')
    .notNull()
    .references(() => bankLogins.id),
});

export const syncRuns = pgTable('sync_runs', {
  id: runId('id').primaryKey().generatedAlwaysAsIdentity(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  startedAt: timestamptz('started_at').notNull(),
  finishedAt: timestamptz('finished_at'),
  windowFrom: day('window_from').notNull(),
  windowTo: day('window_to').notNull(),
  result: text('result'),
  reason: text('reason'),
  added: integer('added'),
});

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

export const syncState = pgTable('sync_state', {
  accountId: uuid('account_id')
    .primaryKey()
    .references(() => accounts.id),
  windowFrom: day('window_from'),
  windowTo: day('window_to'),
  through: day('through'),
  updatedAt: timestamptz('updated_at').notNull(),
});
