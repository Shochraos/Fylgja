import { z } from 'zod';
import { accountKinds } from '../banking/account-kind';
import { readKinds } from '../banking/read-kind';
import { assignmentSources } from '../categories/sorting-kinds';
import { tagSources } from '../goals/goal-kinds';

const amountMinor = z.string().regex(/^-?(0|[1-9][0-9]*)$/);

const amount = z.object({ amountMinor, currency: z.string() });

const calendarDate = z.iso.date();

const timestamp = z.iso.datetime();

const role = z.enum(['owner', 'viewer']);

export const sharedBy = z.object({ username: z.string(), displayName: z.string() }).nullable();

const balance = z.object({ amountMinor, currency: z.string(), observedAt: timestamp });

const lastRun = z.object({
  startedAt: timestamp,
  finishedAt: timestamp.nullable(),
  result: z.string().nullable(),
  reason: z.string().nullable(),
});

const account = z.object({
  kind: z.literal('account'),
  id: z.string(),
  role,
  bankCode: z.string(),
  iban: z.string(),
  currency: z.string(),
  displayName: z.string(),
  accountKind: z.enum(accountKinds).nullable(),
  loginId: z.string().nullable(),
  synced: z.boolean(),
  sharedBy,
  balance: balance.nullable(),
  through: calendarDate.nullable(),
  lastRun: lastRun.nullable(),
});

const depot = z.object({
  kind: z.literal('depot'),
  id: z.string(),
  role,
  bankCode: z.string(),
  depotNumber: z.string(),
  displayName: z.string(),
  loginId: z.string().nullable(),
  synced: z.literal(true),
  sharedBy,
  latest: z
    .object({ statementDate: calendarDate, observedAt: timestamp, total: amount.nullable(), holdingCount: z.number().int() })
    .nullable(),
});

const booking = z.object({
  id: z.string(),
  bookingDate: calendarDate,
  valueDate: calendarDate,
  amountMinor,
  currency: z.string(),
  description: z.string().nullable(),
  bankReference: z.string().nullable(),
  categoryId: z.string().nullable(),
});

const pending = z.object({
  position: z.number().int(),
  bookingDate: calendarDate.nullable(),
  valueDate: calendarDate.nullable(),
  amountMinor,
  currency: z.string(),
  description: z.string().nullable(),
  bankReference: z.string().nullable(),
});

const entryAccount = z.object({ id: z.string(), displayName: z.string() });

const recentBooked = z.object({
  kind: z.literal('booked'),
  account: entryAccount,
  id: z.string(),
  bookingDate: calendarDate,
  valueDate: calendarDate,
  amountMinor,
  currency: z.string(),
  description: z.string().nullable(),
  counterparty: z.string().nullable(),
  bankReference: z.string().nullable(),
  categoryId: z.string().nullable(),
  categorySource: z.enum(assignmentSources).nullable(),
  suggestedCategoryId: z.string().nullable(),
  goal: z.object({ id: z.string(), source: z.enum(tagSources) }).nullable(),
});

const recentPending = z.object({
  kind: z.literal('pending'),
  account: entryAccount,
  position: z.number().int(),
  bookingDate: calendarDate.nullable(),
  valueDate: calendarDate.nullable(),
  amountMinor,
  currency: z.string(),
  description: z.string().nullable(),
  counterparty: z.null(),
  bankReference: z.string().nullable(),
});

const run = z.object({
  kind: z.enum(readKinds),
  startedAt: timestamp,
  finishedAt: timestamp.nullable(),
  windowFrom: calendarDate,
  windowTo: calendarDate,
  result: z.string().nullable(),
  reason: z.string().nullable(),
  added: z.number().int().nullable(),
});

const statement = z.object({
  id: z.string(),
  statementDate: calendarDate,
  observedAt: timestamp,
  total: amount.nullable(),
  holdingCount: z.number().int(),
});

const holding = z.object({
  position: z.number().int(),
  isin: z.string().nullable(),
  wkn: z.string().nullable(),
  name: z.string().nullable(),
  quantity: z.string(),
  quantityKind: z.enum(['units', 'nominal']),
  price: z.string().nullable(),
  priceKind: z.enum(['amount', 'percent']).nullable(),
  priceCurrency: z.string().nullable(),
  priceDate: calendarDate.nullable(),
  value: amount.nullable(),
  acquisitionPrice: z.string().nullable(),
  acquisitionCurrency: z.string().nullable(),
});

export const accountsResponse = z.object({ items: z.array(z.discriminatedUnion('kind', [account, depot])) });

export const bookingPageResponse = z.object({ bookings: z.array(booking), nextCursor: z.string().nullable() });

export const pendingResponse = z.object({ pending: z.array(pending) });

export const recentTransactionsResponse = z.object({
  transactions: z.array(z.discriminatedUnion('kind', [recentBooked, recentPending])),
  uncategorized: z.number().int(),
  counts: z.object({
    all: z.number().int(),
    uncategorized: z.number().int(),
    automatic: z.number().int(),
    pending: z.number().int(),
  }),
});

export const balancesResponse = z.object({ balances: z.array(balance) });

export const runsResponse = z.object({ runs: z.array(run) });

export const statementsResponse = z.object({ statements: z.array(statement) });

export const statementDetailResponse = z.object({ statement: statement.nullable(), holdings: z.array(holding) });
