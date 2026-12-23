import { describe, expect, test } from 'bun:test';
import { bookedEntries } from '../../src/forecast/booked-entries';
import { spreadOverDays } from '../../src/forecast/day-spread';
import { forecast } from '../../src/forecast/forecast-projection';
import { isqrt, rangeHalfWidth } from '../../src/forecast/forecast-range';
import type { CashAccount, ForecastInput, HistoryBooking, MonthCategorySum, PlannedEvent } from '../../src/forecast/forecast-types';
import { historyMonths } from '../../src/forecast/history-months';
import { expandEvents } from '../../src/forecast/planned-events';
import { detectRecurring, scheduleRecurring } from '../../src/forecast/recurring-payments';
import { normalisedIdentity } from '../../src/payments/payment-key';

const today = '2026-12-17';
const noChoices: ForecastInput['choices'] = new Map();

function cashAccount(id: string, coveredFrom: string, through = '2026-12-16'): CashAccount {
  return { id, currency: 'EUR', coveredFrom, through, currentMinor: 500000n };
}

function booking(
  bookingDate: string,
  amountMinor: bigint,
  texts: { counterparty?: string; description?: string; transfer?: boolean; accountId?: string } = {},
): HistoryBooking {
  return {
    id: `${texts.accountId ?? 'cash'} ${bookingDate} ${amountMinor}`,
    accountId: texts.accountId ?? 'cash',
    bookingDate,
    amountMinor,
    currency: 'EUR',
    counterparty: texts.counterparty ?? null,
    description: texts.description ?? null,
    transfer: texts.transfer ?? false,
  };
}

function rent(...days: string[]): HistoryBooking[] {
  return days.map((day) => booking(day, -115000n, { counterparty: 'Hausverwaltung Lindner', description: 'Miete' }));
}

describe('day spread and range', () => {
  test('spreads a month amount over its days with the remainder on the earliest days', () => {
    const spent = spreadOverDays(-1000n, '2026-02');
    expect(spent).toEqual([...Array<bigint>(20).fill(-36n), ...Array<bigint>(8).fill(-35n)]);
    expect(spent.reduce((sum, value) => sum + value, 0n)).toBe(-1000n);
    expect(spreadOverDays(1000n, '2026-02')).toEqual([...Array<bigint>(20).fill(36n), ...Array<bigint>(8).fill(35n)]);
  });

  test('takes exact integer square roots and widens the range with the days ahead', () => {
    expect([isqrt(0n), isqrt(15n), isqrt(16n), isqrt(10n ** 30n)]).toEqual([0n, 3n, 4n, 10n ** 15n]);
    expect(rangeHalfWidth([100000n, 120000n, 80000n], 30)).toBe(20000n);
    expect(rangeHalfWidth([100000n, 120000n, 80000n], 120)).toBe(40000n);
  });
});

describe('booked entries', () => {
  test('a month with very many bookings of one payee takes time in proportion to them', () => {
    const bookings = Array.from({ length: 50_000 }, (_, index) => ({
      ...booking('2026-11-05', -100n, { counterparty: 'Shop' }),
      id: String(index),
    }));
    const start = performance.now();
    const days = bookedEntries({ month: '2026-11', today, currency: 'EUR', bookings, events: [], choices: noChoices });
    const elapsed = performance.now() - start;
    expect(days.get('2026-11-05')).toHaveLength(bookings.length);
    expect(elapsed).toBeLessThan(1_000);
  });
});

describe('history months', () => {
  test('counts the newest run of months every cash account covers', () => {
    expect(historyMonths([cashAccount('a', '2026-10-05')], today)).toEqual(['2026-11']);
    expect(historyMonths([cashAccount('a', '2026-09-04')], today)).toEqual(['2026-10', '2026-11']);
    expect(historyMonths([cashAccount('a', '2026-09-04'), cashAccount('b', '2026-11-02')], today)).toEqual([]);
  });

  test('answers not enough history with one complete month', () => {
    const input = composedInput();
    expect(forecast({ ...input, cashAccounts: [cashAccount('cash', '2026-10-05')] })).toEqual({
      status: 'notEnoughHistory',
      completeMonths: 1,
      requiredMonths: 2,
    });
  });
});

describe('recurring detection', () => {
  test('finds a monthly payment by its counterparty', () => {
    const found = detectRecurring(rent('2026-09-01', '2026-10-01', '2026-11-02'), today, noChoices);
    expect(found.map(({ kind, dayOfMonth, amountMinor, name }) => ({ kind, dayOfMonth, amountMinor, name }))).toEqual([
      { kind: 'payment', dayOfMonth: 1, amountMinor: -115000n, name: 'Hausverwaltung Lindner' },
    ]);
    expect(found[0]?.id).toMatch(/^[0-9a-f]{16}$/);
  });

  test('skips a group with two occurrences in its newest month, a stopped one and dissimilar amounts', () => {
    expect(detectRecurring(rent('2026-09-01', '2026-10-01', '2026-11-02', '2026-11-15'), today, noChoices)).toEqual([]);
    expect(detectRecurring(rent('2026-07-01', '2026-08-01', '2026-09-01'), today, noChoices)).toEqual([]);
    const amounts = [-1299n, -1299n, -2500n];
    const subscription = ['2026-09-05', '2026-10-05', '2026-11-05'].map((day, index) =>
      booking(day, amounts[index] ?? 0n, { counterparty: 'Streaming' }),
    );
    expect(detectRecurring(subscription, today, noChoices)).toEqual([]);
  });

  test('measures days round the month end and falls back to the normalised description', () => {
    const salary = ['2026-09-30', '2026-10-31', '2026-11-01'].map((day) => booking(day, 342000n, { counterparty: 'Arbeitgeber GmbH' }));
    expect(detectRecurring(salary, today, noChoices).map((entry) => entry.kind)).toEqual(['income']);
    expect(normalisedIdentity('Miete 09/2026 Whg 3')).toBe('miete whg');
    const described = ['09', '10', '11'].map((month) => booking(`2026-${month}-03`, -90000n, { description: `Miete ${month}/2026 Whg 3` }));
    expect(detectRecurring(described, today, noChoices).map((entry) => entry.name)).toEqual(['Miete 11/2026 Whg 3']);
  });

  test('an entry keeps its id: a hash of its account, direction and normalised counterparty, else description', () => {
    const idOf = (amountMinor: bigint, texts: Parameters<typeof booking>[2]) =>
      detectRecurring(
        ['2026-09-05', '2026-10-05', '2026-11-05'].map((day) => booking(day, amountMinor, texts)),
        today,
        noChoices,
      ).map(({ id }) => id);
    expect(idOf(-115000n, { counterparty: 'Hausverwaltung  LINDNER 7', description: 'Miete' })).toEqual(['06bd275e9c7ac1b2']);
    expect(idOf(90000n, { description: 'Miete 09/2026 Whg 3' })).toEqual(['896a4727197055b1']);
    expect(idOf(-100n, { counterparty: 'Ä'.repeat(70), accountId: 'joint' })).toEqual(['f12120dc3c56ac35']);
  });

  test('keeps a run a transfer when only an older occurrence is in the Transfer category', () => {
    const moved = ['2026-09-25', '2026-10-25', '2026-11-25'].map((day, index) =>
      booking(day, -50000n, { counterparty: 'Depot', transfer: index < 2 }),
    );
    expect(detectRecurring(moved, today, noChoices).map((entry) => entry.kind)).toEqual(['transfer']);
  });
});

describe('scheduling', () => {
  test('skips a current-month entry due before the anchor and keeps the next month', () => {
    const bookings = rent('2026-09-01', '2026-10-01', '2026-11-02');
    const scheduled = scheduleRecurring(detectRecurring(bookings, today, noChoices), bookings, '2026-12-16', today, '2027-01-31');
    expect(scheduled.map((entry) => entry.day)).toEqual(['2027-01-01']);
  });

  test('places an unbooked entry due after or up to 3 days before the anchor on tomorrow, and none once it is booked', () => {
    const bookings = ['2026-09-15', '2026-10-15', '2026-11-15'].map((day) => booking(day, -4999n, { counterparty: 'Stadtwerke' }));
    const entries = detectRecurring(bookings, today, noChoices);
    expect(scheduleRecurring(entries, bookings, '2026-12-13', today, '2027-01-31').map((entry) => entry.day)).toEqual([
      '2026-12-18',
      '2027-01-15',
    ]);
    const booked = [...bookings, booking('2026-12-14', -4999n, { counterparty: 'Stadtwerke' })];
    expect(scheduleRecurring(entries, booked, '2026-12-13', today, '2027-01-31').map((entry) => entry.day)).toEqual(['2027-01-15']);
    // Up to 3 days before the anchor an unbooked entry still comes tomorrow; 4 days before, it is skipped for December.
    for (const [dayOfMonth, days] of [
      ['13', ['2026-12-18', '2027-01-13']],
      ['12', ['2027-01-12']],
    ] as const) {
      const due = ['09', '10', '11'].map((month) => booking(`2026-${month}-${dayOfMonth}`, -4999n, { counterparty: 'Stadtwerke' }));
      const scheduled = scheduleRecurring(detectRecurring(due, today, noChoices), due, '2026-12-16', today, '2027-01-31');
      expect(scheduled.map((entry) => entry.day)).toEqual([...days]);
    }
  });

  test('repeats a yearly event on 28 February outside leap years and leaves out today and other currencies', () => {
    const event: PlannedEvent = { id: 'e1', name: 'Insurance', day: '2024-02-29', amountMinor: -30000n, currency: 'EUR', repeat: 'yearly' };
    expect(expandEvents([event], today, '2028-03-31', 'EUR').map((entry) => entry.day)).toEqual(['2027-02-28', '2028-02-29']);
    expect(expandEvents([{ ...event, day: today, repeat: 'once' }], today, '2028-03-31', 'EUR')).toEqual([]);
    expect(expandEvents([{ ...event, currency: 'USD' }], today, '2028-03-31', 'EUR')).toEqual([]);
  });
});

function monthSums(month: string): MonthCategorySum[] {
  const row = { month, currency: 'EUR', transfer: false, inMinor: 0n, outMinor: 0n };
  return [
    { ...row, accountId: 'cash', categoryId: null, inMinor: 342000n, outMinor: -80000n },
    { ...row, accountId: 'cash', categoryId: 'housing', outMinor: -115000n },
    { ...row, accountId: 'cash', categoryId: 'transfer', transfer: true, outMinor: -50000n },
    { ...row, accountId: 'savings', categoryId: 'transfer', transfer: true, inMinor: 50000n },
  ];
}

function composedInput(): ForecastInput {
  const coveredFrom = '2026-09-20';
  const transfers = ['09', '10', '11'].flatMap((month) => [
    booking(`2026-${month}-25`, -50000n, { counterparty: 'Own savings', transfer: true }),
    booking(`2026-${month}-26`, 50000n, { counterparty: 'Own checking', transfer: true, accountId: 'savings' }),
  ]);
  return {
    today,
    months: 3,
    cashAccounts: [cashAccount('cash', coveredFrom)],
    historyAccounts: [
      { id: 'cash', currency: 'EUR', coveredFrom, through: '2026-12-16' },
      { id: 'savings', currency: 'EUR', coveredFrom, through: '2026-12-16' },
    ],
    sums: [...monthSums('2026-10'), ...monthSums('2026-11')],
    bookings: [
      ...rent('2026-10-01', '2026-11-01', '2026-12-01'),
      ...['2026-09-30', '2026-10-30', '2026-11-30'].map((day) => booking(day, 342000n, { counterparty: 'Arbeitgeber GmbH' })),
      ...transfers,
    ],
    events: [],
    assumptions: { spendingBasis: '3m', monthlyIncomeMinor: null, investmentReturn: '0', cashWarningMinor: null },
    model: { enabled: true, stored: null, balanceAtAnchor: null },
    choices: noChoices,
    netWorthMinor: 2000000n,
    investmentsMinor: 0n,
    missing: [],
  };
}

function monthlyDeltas(input: ForecastInput): { netWorth: bigint[]; cash: bigint[]; saved: bigint } {
  const result = forecast(input);
  if (result.status !== 'ready') throw new Error('expected a ready forecast');
  const future = result.months.filter((month) => !month.current);
  return {
    netWorth: future.map((month) => month.changeMinor),
    cash: future.map((month) => month.cashEndMinor - month.cashStartMinor),
    saved: result.savedMinor,
  };
}

describe('composed forecast', () => {
  test('saves the basis amount and moves cash by the cash net, transfer included, in every full month', () => {
    const input = composedInput();
    const result = forecast(input);
    if (result.status !== 'ready') throw new Error('expected a ready forecast');
    expect(result.basis).toBe('lastMonth');
    expect(result.savedMinor).toBe(147000n);
    expect(result.recurring.map(({ accountId, kind, cash }) => ({ accountId, kind, cash }))).toEqual([
      { accountId: 'cash', kind: 'payment', cash: true },
      { accountId: 'cash', kind: 'transfer', cash: true },
      { accountId: 'cash', kind: 'income', cash: true },
      { accountId: 'savings', kind: 'transfer', cash: false },
    ]);
    expect(result.days[0]?.day).toBe('2026-12-18');
    expect(result.days.at(-1)?.day).toBe('2027-03-31');
    const before = result.days.find((day) => day.day === '2027-01-24');
    const moved = result.days.find((day) => day.day === '2027-01-25');
    expect(moved?.entries.map(({ kind, amountMinor }) => ({ kind, amountMinor }))).toEqual([{ kind: 'transfer', amountMinor: -50000n }]);
    expect([(moved?.cashMinor ?? 0n) - (before?.cashMinor ?? 0n), (moved?.netWorthMinor ?? 0n) - (before?.netWorthMinor ?? 0n)]).toEqual([
      -52580n,
      -2580n,
    ]);
    expect(monthlyDeltas(input)).toEqual({ netWorth: [147000n, 147000n, 147000n], cash: [97000n, 97000n, 97000n], saved: 147000n });
    expect(forecast(input)).toEqual(result);
  });

  test('raises both monthly deltas by an income assumption above the basis income', () => {
    const input = composedInput();
    const raised = monthlyDeltas({ ...input, assumptions: { ...input.assumptions, monthlyIncomeMinor: 352000n } });
    expect(raised).toEqual({ netWorth: [157000n, 157000n, 157000n], cash: [107000n, 107000n, 107000n], saved: 157000n });
  });
});
