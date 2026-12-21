import { z } from 'zod';
import { accountKinds } from '../banking/account-kind';
import { isCalendarMonth } from '../dates/calendar-month';
import { manualAccountKinds } from '../manual-accounts/manual-account-kind';
import { historyMonths } from '../read-api/net-worth-reads';
import { loginResponse } from './bank-login-schemas';
import { firstValue } from './read-query';
import { sharedBy } from './read-schemas';

const maxChosenAccounts = 20;

const flag = firstValue
  .pipe(z.enum(['true', 'false']))
  .transform((value) => value === 'true')
  .default(true);

const months = firstValue
  .pipe(z.string().regex(/^[1-9][0-9]?$/))
  .transform(Number)
  .pipe(z.number().min(historyMonths.min).max(historyMonths.max))
  .default(historyMonths.fallback);

const month = firstValue.pipe(z.string().refine(isCalendarMonth)).optional();

export const accountIds = firstValue
  .transform((value) => value.toLowerCase().split(','))
  .pipe(z.array(z.guid()).min(1).max(maxChosenAccounts))
  .optional();

export const overviewQuery = z.object({ investments: flag, liabilities: flag });

export const historyQuery = z.object({ months, investments: flag, liabilities: flag });

export const cashBalanceQuery = z.object({ month, accounts: accountIds });

const amountMinor = z.string().regex(/^-?(0|[1-9][0-9]*)$/);

const amount = z.object({ amountMinor, currency: z.string() });

const calendarDate = z.iso.date();

const timestamp = z.iso.datetime();

const role = z.enum(['owner', 'viewer']);

const accountItem = z.object({
  kind: z.literal('account'),
  id: z.string(),
  accountKind: z.enum(accountKinds).nullable(),
  displayName: z.string(),
  iban: z.string(),
  currency: z.string(),
  role,
  sharedBy,
  counted: z.boolean(),
  balance: z.object({ amountMinor, currency: z.string(), observedAt: timestamp }).nullable(),
  afterPending: amount.nullable(),
  monthChange: amount.nullable(),
  through: calendarDate.nullable(),
  coveredFrom: calendarDate.nullable(),
  synced: z.boolean(),
  lastCompleteSync: timestamp.nullable(),
});

const depotItem = z.object({
  kind: z.literal('depot'),
  id: z.string(),
  displayName: z.string(),
  depotNumber: z.string(),
  role,
  sharedBy,
  counted: z.boolean(),
  value: z.object({ amountMinor, currency: z.string(), statementDate: calendarDate }).nullable(),
  paidIn: amount.nullable(),
  gain: amount.nullable(),
  monthChange: amount.nullable(),
  lastCompleteSync: timestamp.nullable(),
});

const items = z.array(z.discriminatedUnion('kind', [accountItem, depotItem]));

const manualItem = z.object({
  kind: z.literal('manual'),
  id: z.string(),
  displayName: z.string(),
  accountKind: z.enum(manualAccountKinds),
  currency: z.string(),
  role,
  sharedBy,
  counted: z.boolean(),
  balance: z.object({ amountMinor, currency: z.string(), day: calendarDate }).nullable(),
  paidIn: amount.nullable(),
  gain: amount.nullable(),
  monthChange: amount.nullable(),
});

const manualGroup = z.object({
  bank: z.object({ id: z.string(), name: z.string() }).nullable(),
  lastEntryDay: calendarDate.nullable(),
  subtotals: z.array(amount),
  items: z.array(manualItem),
});

const groupFigures = { lastCompleteSync: timestamp.nullable(), subtotals: z.array(amount), items };

const heldBank = loginResponse.omit({ accounts: true, depots: true }).extend(groupFigures);

const unlistedBank = z.object({ id: z.string(), login: z.null(), ...groupFigures });

const codeBank = z.object({ id: z.null(), login: z.null(), bankCode: z.string(), ...groupFigures });

const sharedItems = z.array(z.discriminatedUnion('kind', [accountItem, depotItem, manualItem]));

const split = z.object({
  cash: amount.nullable(),
  savings: amount.nullable(),
  investments: amount.nullable(),
  liabilities: amount.nullable(),
  other: amount.nullable(),
});

export const overviewResponse = z.object({
  banks: z.array(z.union([heldBank, unlistedBank, codeBank])),
  shared: z.array(z.object({ sharedBy, items: sharedItems })),
  manual: z.array(manualGroup),
  netWorth: z.object({
    totals: z.array(
      z.object({ currency: z.string(), total: amount, afterPending: amount.nullable(), changeSinceMonthEnd: amount.nullable(), split }),
    ),
    missing: z.array(z.string()),
    changeMissing: z.array(z.string()),
  }),
});

export const historyResponse = z.object({
  points: z.array(
    z.object({ day: calendarDate, totals: z.array(z.object({ currency: z.string(), amountMinor })), missing: z.array(z.string()) }),
  ),
});

const cashDay = z.object({ day: calendarDate, amountMinor: amountMinor.nullable() });

export const cashBalanceResponse = z.object({
  month: z.string(),
  currency: z.string().nullable(),
  days: z.array(cashDay),
  previousDays: z.array(cashDay),
  current: z.object({ amountMinor, observedAt: timestamp, afterPendingMinor: amountMinor.nullable() }).nullable(),
});
