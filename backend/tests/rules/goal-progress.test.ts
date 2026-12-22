import { describe, expect, test } from 'bun:test';
import { type GoalTerms, goalProgress } from '../../src/goals/goal-progress';
import { bankAmounts, manualAmounts, taggedAmounts } from '../../src/goals/saved-amounts';

type DayAmount = readonly [string, bigint];

const target = 120_000n;

const unavailable = {
  status: 'unavailable',
  savedMinor: null,
  remainingMinor: null,
  thisMonthMinor: null,
  neededPerMonthMinor: null,
  paceMinor: null,
  shortfallMinor: null,
  reachMonth: null,
  planMinor: null,
} as const;

function goal(terms: Partial<GoalTerms> = {}): GoalTerms {
  return { targetMinor: target, targetDay: null, createdDay: '2026-01-01', ...terms };
}

function tagged({ createdDay }: GoalTerms, startingMinor: bigint, days: readonly DayAmount[]) {
  const bookings = days.map(([day, amountMinor]) => ({ day, amountMinor }));
  return taggedAmounts({ kind: 'account', startingMinor, createdDay, bookings });
}

function manual(...days: readonly DayAmount[]) {
  return manualAmounts(days.map(([day, amountMinor]) => ({ day, amountMinor, paidInMinor: null })));
}

function monthly(months: readonly string[], amount: bigint): DayAmount[] {
  return months.map((month) => [`${month}-15`, amount]);
}

describe('goal status and plan', () => {
  test('a dated goal is behind below the plan at the last month end, and on track at or above it', () => {
    const terms = goal({ targetDay: '2026-12-31' });
    // 31 December 2025 to 31 December 2026 is 365 days, to 31 March 90: 120,000 × 90 / 365 = 29,589.04.
    const at = (march: bigint) => goalProgress(terms, tagged(terms, 0n, [['2026-03-31', march]]), '2026-04-10');
    expect(at(29_588n)).toMatchObject({ status: 'behind', planMinor: 29_589n });
    expect(at(29_589n)).toMatchObject({ status: 'onTrack', planMinor: 29_589n, shortfallMinor: null });
    const caughtUpInApril = tagged(terms, 0n, [['2026-04-01', 60_000n]]);
    expect(goalProgress(terms, caughtUpInApril, '2026-04-30')).toMatchObject({ status: 'behind', planMinor: 29_589n });
    expect(goalProgress(terms, caughtUpInApril, '2026-05-01')).toMatchObject({ status: 'onTrack', planMinor: 39_452n });
  });

  test('the plan counts the days of a leap February', () => {
    const terms = goal({ createdDay: '2028-02-01', targetDay: '2028-03-31', targetMinor: 60_000n });
    const saved = tagged(terms, 0n, [['2028-02-29', 29_000n]]);
    // 31 January to 31 March 2028 is 60 days, to 29 February 29.
    expect(goalProgress(terms, saved, '2028-03-01')).toMatchObject({
      status: 'onTrack',
      planMinor: 29_000n,
      savedMinor: 29_000n,
      thisMonthMinor: 0n,
      paceMinor: 29_000n,
      neededPerMonthMinor: 31_000n,
    });
    expect(goalProgress(terms, saved, '2028-02-29')).toMatchObject({
      status: 'onTrack',
      planMinor: null,
      thisMonthMinor: 29_000n,
      paceMinor: null,
      neededPerMonthMinor: 30_000n,
    });
  });

  test('a month the goal existed for only partly is not judged', () => {
    const at = (createdDay: string, today: string) => {
      const terms = goal({ createdDay, targetDay: '2026-12-31' });
      const { status, planMinor } = goalProgress(terms, tagged(terms, 0n, []), today);
      return [status, planMinor !== null];
    };
    expect(at('2026-03-02', '2026-04-01')).toEqual(['onTrack', false]);
    expect(at('2026-03-01', '2026-04-01')).toEqual(['behind', true]);
    expect(at('2026-03-31', '2026-04-30')).toEqual(['onTrack', false]);
    expect(at('2026-03-31', '2026-05-01')).toEqual(['behind', true]);
  });

  test('a goal met by its starting amount is reached whatever the date; an unmet one is overdue after its target day', () => {
    const terms = goal({ targetDay: '2026-02-28' });
    expect(goalProgress(terms, tagged(terms, target, []), '2026-03-01')).toEqual({
      ...unavailable,
      status: 'reached',
      savedMinor: target,
      remainingMinor: 0n,
      thisMonthMinor: 0n,
      paceMinor: 0n,
    });
    const saved = tagged(terms, 20_000n, []);
    expect(goalProgress(terms, saved, '2026-02-28')).toMatchObject({ status: 'behind', neededPerMonthMinor: 100_000n });
    expect(goalProgress(terms, saved, '2026-03-01')).toEqual({
      ...unavailable,
      status: 'overdue',
      savedMinor: 20_000n,
      remainingMinor: 100_000n,
      thisMonthMinor: 0n,
      paceMinor: 0n,
    });
  });

  test('the plan of a goal that stood above its target before its creation stays at the target', () => {
    const terms = goal({ createdDay: '2026-02-01', targetDay: '2026-12-31', targetMinor: 80_000n });
    const from = (march: bigint) =>
      goalProgress(terms, manual(['2026-01-10', 120_000n], ['2026-03-20', march], ['2026-04-02', 75_000n]), '2026-04-10');
    // The line from 120,000 falls to about 113,000 by 31 March, still above both amounts.
    expect(from(100_000n)).toMatchObject({ status: 'onTrack', planMinor: 80_000n, neededPerMonthMinor: 0n, shortfallMinor: null });
    expect(from(80_000n)).toMatchObject({ status: 'onTrack', planMinor: 80_000n, neededPerMonthMinor: 0n });
    expect(from(79_991n)).toMatchObject({ status: 'behind', planMinor: 80_000n, neededPerMonthMinor: 1n });
  });

  test('without amounts every figure is null', () => {
    expect(goalProgress(goal(), null, '2026-03-01')).toEqual(unavailable);
  });
});

describe('goal amounts per month', () => {
  test('the amount per month counts the current month and every later one that ends by the target day, rounded up', () => {
    const needed = (today: string, targetDay: string, days: readonly DayAmount[] = []) => {
      const terms = goal({ createdDay: today, targetDay, targetMinor: 100_000n });
      return goalProgress(terms, tagged(terms, 0n, days), today).neededPerMonthMinor;
    };
    expect(needed('2026-01-31', '2026-03-31')).toBe(33_334n);
    expect(needed('2026-01-31', '2026-03-30')).toBe(50_000n);
    expect(needed('2026-01-10', '2026-04-01')).toBe(33_334n);
    expect(needed('2026-01-10', '2026-02-01')).toBe(100_000n);
    expect(needed('2026-01-10', '2026-01-20')).toBe(100_000n);
    expect(needed('2028-01-10', '2028-02-28')).toBe(100_000n);
    expect(needed('2028-01-10', '2028-02-29')).toBe(50_000n);
    expect(needed('2026-12-31', '2027-01-31')).toBe(50_000n);
    // What came in this month leaves the month's amount as it was; a balance above the target at the month end needs nothing.
    expect(needed('2026-01-31', '2026-02-28', [['2026-01-31', 50_000n]])).toBe(50_000n);
    const drawnDown: readonly DayAmount[] = [
      ['2025-12-31', 110_000n],
      ['2026-01-05', -20_000n],
    ];
    expect(needed('2026-01-31', '2026-02-28', drawnDown)).toBe(0n);
  });

  test('the pace averages the last three complete months from the first counted one on, rounded half away from zero', () => {
    const pace = (createdDay: string, days: readonly DayAmount[]) => {
      const terms = goal({ createdDay });
      return goalProgress(terms, tagged(terms, 1_000n, days), '2026-06-30').paceMinor;
    };
    const months = ['2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];
    expect(pace('2026-01-01', monthly(months, 900n))).toBe(900n);
    expect(pace('2026-01-01', [['2026-05-31', 100n]])).toBe(33n);
    expect(pace('2026-05-31', [['2026-05-31', 500n]])).toBe(500n);
    expect(pace('2026-06-01', [['2026-04-30', 501n]])).toBe(251n);
    expect(pace('2026-06-01', [['2026-04-30', -501n]])).toBe(-251n);
    expect(pace('2026-06-01', [['2026-06-01', 500n]])).toBeNull();
  });

  test('a goal behind its plan names what its pace leaves missing, with what this month already brought', () => {
    const terms = goal({ createdDay: '2025-12-01', targetDay: '2026-06-30' });
    const paid = monthly(['2026-01', '2026-02', '2026-03'], 10_000n);
    const inApril = (amount: bigint) => goalProgress(terms, tagged(terms, 0n, [...paid, ['2026-04-01', amount]]), '2026-04-01');
    // April ends at 40,000 by the pace, May and June add 10,000 each.
    expect(inApril(0n)).toMatchObject({ status: 'behind', paceMinor: 10_000n, shortfallMinor: 60_000n });
    expect(inApril(25_000n).shortfallMinor).toBe(45_000n);
    expect(inApril(80_000n).shortfallMinor).toBe(0n);
  });

  test('an open goal names the first month whose end reaches the target, up to 100 years ahead', () => {
    const terms = goal({ createdDay: '2026-09-01' });
    const reach = (perMonth: bigint, targetMinor = target) =>
      goalProgress({ ...terms, targetMinor }, tagged(terms, 0n, monthly(['2026-09', '2026-10', '2026-11'], perMonth)), '2026-12-31');
    expect(reach(30_000n)).toMatchObject({ status: 'open', reachMonth: '2026-12', planMinor: null, neededPerMonthMinor: null });
    expect(reach(20_000n).reachMonth).toBe('2027-02');
    expect(reach(-1n).reachMonth).toBeNull();
    expect(reach(0n).reachMonth).toBeNull();
    // Three months are saved, December is the fourth, then 1,200 months follow.
    expect(reach(1n, 1_204n).reachMonth).toBe('2126-12');
    expect(reach(1n, 1_205n).reachMonth).toBeNull();
  });
});

describe('goals on a balance', () => {
  test('a bank balance outside its coverage falls back to today for the month and to the known months for the pace', () => {
    const terms = goal({ createdDay: '2026-03-01', targetDay: '2026-12-31' });
    const saved = bankAmounts(51_000n, {
      closingDay: '2026-05-09',
      closingMinor: 50_000n,
      coverageFrom: '2026-03-31',
      dailySums: [
        { day: '2026-04-30', amountMinor: 6_000n },
        { day: '2026-05-02', amountMinor: 4_000n },
      ],
    });
    // The line starts at the first known balance, 40,000 on 31 March; 30 of its 275 days have passed on 30 April.
    expect(goalProgress(terms, saved, '2026-05-10')).toMatchObject({
      status: 'behind',
      savedMinor: 51_000n,
      thisMonthMinor: 5_000n,
      paceMinor: 6_000n,
      planMinor: 48_727n,
      neededPerMonthMinor: 9_250n,
    });
    expect(goalProgress(terms, saved, '2026-06-01')).toMatchObject({
      status: 'onTrack',
      thisMonthMinor: 0n,
      paceMinor: 6_000n,
      planMinor: null,
    });
    expect(bankAmounts(null, null)).toBeNull();
  });

  test('a manual balance holds until its next entry, and a plan from below zero rounds down', () => {
    const terms = goal({ createdDay: '2026-02-01', targetDay: '2026-03-31', targetMinor: 100n });
    // 31 January to 31 March is 59 days, to 28 February 28: -1,000 + 1,100 × 28 / 59 = -477.97.
    expect(goalProgress(terms, manual(['2026-01-10', -1_000n]), '2026-03-01')).toMatchObject({
      status: 'behind',
      savedMinor: -1_000n,
      paceMinor: 0n,
      planMinor: -478n,
    });
    expect(manual()).toBeNull();
  });
});
