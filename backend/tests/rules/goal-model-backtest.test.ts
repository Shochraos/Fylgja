import { expect, test } from 'bun:test';
import { goalMatches, type HandTag, knownPayments, type RuleGoal, type RuleTag, ruleTags } from '../../src/goals/goal-rule';
import type { UntaggedBooking } from '../../src/goals/tagged-payments';
import { readyGoals } from '../../src/goals/tagging-places';
import { pythonGoalModel } from '../../src/ml/goal-model';
import { goalTaggingOutcome } from '../../src/sync-jobs/goal-tagging-outcome';

interface Payment extends Omit<UntaggedBooking, 'takenOff'> {
  /** The goal that the payment really belongs to. */
  readonly goalId: string | null;
}

const fund = { kind: 'elsewhere', currency: 'EUR', accountId: null, archived: false } as const;
const goals: readonly RuleGoal[] = ['shares', 'holiday', 'house'].map((id) => ({ ...fund, id }));

const shops = ['Bakery', 'Butcher', 'Florist', 'Pharmacy', 'Bookshop', 'Garage', 'Cinema', 'Railway', 'Grocer', 'Optician', 'Baker Lane'];

const deposits = [20_000n, 90_000n, 5_000n, 150_000n, 35_000n];

/** One made-up year of a user who saves for three goals. */
function madeUpYear(): readonly Payment[] {
  const payments: Payment[] = [];
  const pay = (
    month: number,
    day: number,
    amountMinor: bigint,
    counterparty: string,
    description: string,
    goalId: string | null = null,
  ) => {
    const accountId = counterparty === 'Jane Doe' && amountMinor > 0n ? 'savings' : 'giro';
    const date = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    payments.push({
      id: `booking-${payments.length}`,
      accountId,
      currency: 'EUR',
      day: date,
      amountMinor,
      counterparty,
      description,
      goalId,
    });
  };
  for (let month = 1; month <= 12; month += 1) {
    pay(month, 1, -92_000n, 'Property Management North', 'Rent flat 12');
    pay(month, 27, 285_000n, 'Example Ltd', 'Salary');
    for (const [index, shop] of shops.entries())
      pay(month, 5 + index, -1_500n - BigInt(index * month) * 100n, `${shop} ${month % 2 === 0 ? 'North' : 'South'}`, 'Card payment');
    // A saving plan that is raised in summer, and deposits of any size.
    pay(month, 2, month < 6 ? -10_000n : -25_000n, 'Example Broker', 'Saving plan', 'shares');
    pay(month, 20, -(deposits[month % deposits.length] ?? 0n), 'Example Broker', 'Deposit', 'shares');
    // Two transfers to the own name of which only one belongs to a goal, and the side of it that arrives.
    pay(month, 3, -15_000n, 'Jane Doe', 'Holiday', 'holiday');
    pay(month, 3, 15_000n, 'Jane Doe', 'Holiday');
    pay(month, 4, -14_000n, 'Jane Doe', 'Household');
    // The building society has another name from July on.
    pay(month, 6, -20_000n, month < 7 ? 'Example Building Society' : 'EBS Building Society', 'Contract 4711', 'house');
  }
  return payments;
}

type Way = (handTagged: readonly HandTag[], untagged: readonly UntaggedBooking[]) => Promise<readonly RuleTag[]>;

/** The user tags the first two months, and later every quarter what was missed, and takes off what was wrong. */
async function replayed(way: Way): Promise<{ found: number; missed: number; wrong: number }> {
  const payments = madeUpYear();
  const byId = new Map(payments.map((payment) => [payment.id, payment]));
  const own = new Set(payments.filter(({ goalId, day }) => goalId !== null && day < '2026-03').map(({ id }) => id));
  const automatic = new Set<string>();
  const rejected: { bookingId: string; goalId: string }[] = [];
  const count = { found: 0, missed: 0, wrong: 0 };
  for (const end of ['2026-04', '2026-07', '2026-10', '2027-01']) {
    const seen = payments.filter(({ day }) => day < end);
    const handTagged = seen.flatMap((payment) =>
      own.has(payment.id) && payment.goalId !== null ? [{ ...payment, goalId: payment.goalId }] : [],
    );
    const untagged = seen
      .filter(({ id }) => !own.has(id) && !automatic.has(id))
      .map((payment) => ({ ...payment, takenOff: rejected.some(({ bookingId }) => bookingId === payment.id) }));
    for (const { bookingId, goalId } of ruleTags(await way(handTagged, untagged), rejected)) {
      if (byId.get(bookingId)?.goalId === goalId) automatic.add(bookingId);
      else rejected.push({ bookingId, goalId });
    }
    for (const { id, goalId } of seen) {
      if (goalId === null || own.has(id) || automatic.has(id)) continue;
      count.missed += 1;
      own.add(id);
    }
  }
  return { ...count, found: automatic.size, wrong: rejected.length };
}

test('over a made-up year the model finds more payments than the rule and tags none wrongly', async () => {
  const lines: string[] = [];
  const model = pythonGoalModel(process.env.ML_PYTHON, { log: (line) => lines.push(line) });
  const byRule = await replayed(async (handTagged, untagged) => goalMatches(knownPayments(goals, handTagged), untagged));
  const byModel = await replayed(async (handTagged, untagged) => {
    const tags = await goalTaggingOutcome(
      { ready: readyGoals(goals, handTagged), handTagged, untagged },
      model,
      new AbortController().signal,
    );
    if (tags === 'useRule') throw new Error('the model did not answer');
    return tags;
  });
  expect(lines).toEqual([]);
  expect(byRule).toEqual({ found: 23, missed: 17, wrong: 12 });
  expect(byModel).toEqual({ found: 37, missed: 3, wrong: 0 });
}, 60_000);
