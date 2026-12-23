import { expect, test } from 'bun:test';
import { goalExamples, noGoal } from '../../src/goals/goal-examples';
import type { HandTag } from '../../src/goals/goal-rule';
import type { UntaggedBooking } from '../../src/goals/tagged-payments';
import { readyGoals } from '../../src/goals/tagging-places';
import type { GoalModel } from '../../src/ml/goal-model';
import { goalTaggingOutcome } from '../../src/sync-jobs/goal-tagging-outcome';

function handTag(day: string, amountMinor: bigint, change: Partial<HandTag> = {}): HandTag {
  return { goalId: 'holiday', accountId: 'giro', day, amountMinor, counterparty: 'Jane Doe', description: 'Holiday', ...change };
}

function untagged(id: string, day: string, amountMinor: bigint, change: Partial<UntaggedBooking> = {}): UntaggedBooking {
  const booking = { accountId: 'giro', currency: 'EUR', counterparty: 'Jane Doe', description: 'Holiday', takenOff: false };
  return { id, day, amountMinor, ...booking, ...change };
}

const tags = [handTag('2026-03-01', -10_000n), handTag('2026-06-01', -12_000n)];

/** Whether the booking teaches the model that it belongs to no goal. */
function teaches(booking: UntaggedBooking): boolean {
  return goalExamples(tags, [booking]).examples.some(({ label }) => label === noGoal);
}

test('a booking that reads like a tagged one teaches only when a newer one is tagged and its amount is of another size', () => {
  const otherSize = -1_000n;
  expect(teaches(untagged('passed over', '2026-06-01', otherSize))).toBe(true);
  expect(teaches(untagged('still open', '2026-06-02', otherSize))).toBe(false);
  // 10,000 and 12,000 have 14 bits; 4,095 is the largest amount with 12, and 32,768 the smallest with 16.
  expect([-4_095n, -4_096n, -32_767n, -32_768n].map((amount) => teaches(untagged('size', '2026-05-01', amount)))).toEqual([
    true,
    false,
    false,
    true,
  ]);
  // The other side of a transfer reads the same.
  expect(teaches(untagged('other side', '2026-06-02', 10_000n, { accountId: 'savings' }))).toBe(false);
  expect(teaches(untagged('other text', '2026-06-02', -10_000n, { description: 'Household' }))).toBe(true);
  expect(teaches(untagged('other payee', '2026-06-02', -10_000n, { counterparty: 'John Doe' }))).toBe(true);
});

test("a booking from before its payee's first tag teaches nothing, and one that the user took off a goal always does", () => {
  expect(teaches(untagged('before', '2026-02-28', -10_000n, { description: 'Household' }))).toBe(false);
  expect(teaches(untagged('on the day', '2026-03-01', -10_000n, { description: 'Household' }))).toBe(true);
  expect(teaches(untagged('taken off', '2026-02-28', -10_000n, { takenOff: true }))).toBe(true);
  expect(teaches(untagged('nameless', '2026-06-02', -10_000n, { counterparty: '4711', takenOff: true }))).toBe(false);
  expect(teaches(untagged('no amount', '2026-06-02', 0n, { takenOff: true }))).toBe(false);
});

test('tags alike count together up to five, a payee without a tag counts once, and the order of the bookings changes nothing', () => {
  const many = Array.from({ length: 6 }, (_, index) => handTag(`2026-0${index + 1}-01`, -10_000n));
  const house = handTag('2026-06-01', -10_000n, { goalId: 'house' });
  const shop = (id: string, day: string, description: string) => untagged(id, day, -500n, { counterparty: 'Bakery', description });
  const open = [shop('a', '2026-06-01', 'older'), shop('c', '2026-06-02', 'newest'), shop('b', '2026-06-02', 'same day')];
  const { examples, otherPayees } = goalExamples([...many, house], open);
  expect(examples).toEqual([
    { payee: 'bakery', text: 'bakery newest', out: true, size: 9, label: noGoal, weight: 1 },
    { payee: 'jane doe', text: 'jane doe holiday', out: true, size: 14, label: 'holiday', weight: 5 },
    { payee: 'jane doe', text: 'jane doe holiday', out: true, size: 14, label: 'house', weight: 1 },
  ]);
  expect(otherPayees).toBe(1);
  // One that the user took off a goal teaches for itself, also beside a newer booking of its payee.
  const removed = { ...shop('removed', '2026-05-01', 'taken off'), takenOff: true };
  expect(goalExamples([house], [...open, removed]).examples.map(({ text }) => text)).toEqual(
    expect.arrayContaining(['bakery newest', 'bakery taken off']),
  );
  expect(goalExamples([house, ...many].reverse(), [...open].reverse())).toEqual({ examples, otherPayees });
});

test('at most 500 examples: the newest 250 of tags and the newest others', () => {
  const word = (index: number) => String.fromCharCode(97 + Math.floor(index / 26), 97 + (index % 26));
  const day = (index: number) => new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
  const own = Array.from({ length: 260 }, (_, index) => handTag(day(index), -10_000n, { description: word(index) }));
  const shops = Array.from({ length: 300 }, (_, index) =>
    untagged(`shop-${index}`, day(index), -500n, { counterparty: `Shop ${word(index)}` }),
  );
  const texts = goalExamples(own, shops).examples.map(({ text }) => text);
  const expected = [
    ...own.slice(10).map((_, index) => `jane doe ${word(index + 10)}`),
    ...shops.slice(50).map((_, index) => `shop ${word(index + 50)} holiday`),
  ];
  expect([...texts].sort()).toEqual(expected.sort());
  expect(goalExamples(own.slice(0, 1), shops).examples).toHaveLength(301);
});

test('at most 5,000 bookings are asked about, the newest first', async () => {
  const goal = { id: 'holiday', kind: 'elsewhere', currency: 'EUR', accountId: null, archived: false } as const;
  const shops = Array.from({ length: 20 }, (_, index) =>
    untagged(`shop-${index}`, '2026-06-02', -500n, { counterparty: `Shop ${String.fromCharCode(97 + index)}` }),
  );
  const open = [...shops, ...Array.from({ length: 5_000 }, (_, index) => untagged(`open-${index}`, '2026-06-01', -10_000n))];
  const asked: string[] = [];
  const model: GoalModel = {
    ask: async (_, questions) => {
      asked.push(...questions.map(({ id }) => id));
      return new Map();
    },
  };
  const input = { ready: readyGoals([goal], tags), handTagged: tags, untagged: open };
  expect(await goalTaggingOutcome(input, model, new AbortController().signal)).toEqual([]);
  expect(asked).toEqual(open.slice(0, 5_000).map(({ id }) => id));
});
