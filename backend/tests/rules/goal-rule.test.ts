import { describe, expect, test } from 'bun:test';
import { goalMatches, type HandTag, knownPayments, type RuleCandidate, type RuleGoal, ruleTags } from '../../src/goals/goal-rule';

const fund: RuleGoal = { id: 'fund', kind: 'elsewhere', currency: 'EUR', accountId: null, archived: false };
const house: RuleGoal = { ...fund, id: 'house' };
const onGiro: RuleGoal = { ...fund, id: 'giro-goal', kind: 'account', accountId: 'giro' };

function handTag(day: string, amountMinor: bigint, change: Partial<HandTag> = {}): HandTag {
  return { goalId: 'fund', accountId: 'giro', day, amountMinor, counterparty: 'Broker AG', description: null, ...change };
}

function candidate(change: Partial<RuleCandidate> = {}): RuleCandidate {
  return {
    id: 'next',
    accountId: 'giro',
    currency: 'EUR',
    day: '2026-03-01',
    amountMinor: -10_000n,
    counterparty: 'BROKER AG 0815',
    description: 'plan 7',
    ...change,
  };
}

const twoTags = [handTag('2026-02-01', -10_000n), handTag('2026-01-01', -10_000n)];

function goalOf(
  booking: RuleCandidate,
  handTagged: readonly HandTag[] = twoTags,
  goals: readonly RuleGoal[] = [fund],
  rejected: readonly { goalId: string; bookingId: string }[] = [],
): string | undefined {
  const [tag, ...others] = ruleTags(goalMatches(knownPayments(goals, handTagged), [booking]), rejected);
  expect(others).toEqual([]);
  return tag?.goalId;
}

describe('which goal a booking is tagged to', () => {
  test('two hand-made tags of one payment make the rule know its account, direction and counterparty, else its text', () => {
    expect(goalOf(candidate())).toBe('fund');
    expect(goalOf(candidate(), twoTags.slice(0, 1))).toBeUndefined();
    expect(
      goalOf(candidate(), [handTag('2026-01-01', -10_000n), handTag('2026-02-01', -10_000n, { counterparty: 'Other' })]),
    ).toBeUndefined();
    expect(goalOf(candidate({ accountId: 'joint' }))).toBeUndefined();
    expect(goalOf(candidate({ amountMinor: 10_000n }))).toBeUndefined();
    expect(goalOf(candidate({ counterparty: 'Other' }))).toBeUndefined();
    const byText = twoTags.map((tag, index) => ({ ...tag, counterparty: null, description: `Broker AG ${index}` }));
    expect(goalOf(candidate({ counterparty: null, description: 'broker ag 9' }), byText)).toBe('fund');
  });

  test('a booking before the first hand-made tag or in another currency stays untagged', () => {
    expect(goalOf(candidate({ day: '2026-01-01' }))).toBe('fund');
    expect(goalOf(candidate({ day: '2025-12-31' }))).toBeUndefined();
    expect(goalOf(candidate({ currency: 'USD' }))).toBeUndefined();
  });

  test('the amount lies within 20 % of the lower median, or within 100 minor units of a small one', () => {
    const near = (amountMinor: bigint, ...tagged: readonly bigint[]) =>
      goalOf(
        candidate({ amountMinor }),
        tagged.map((amount) => handTag('2026-01-01', amount)),
      ) === 'fund';
    expect([12_000n, 12_001n, 8_000n, 7_999n].map((amount) => near(amount, 10_000n, 20_000n, 10_000n))).toEqual([true, false, true, false]);
    expect([10_000n, 20_000n].map((amount) => near(amount, 10_000n, 20_000n))).toEqual([true, false]);
    expect([-10_000n, -20_000n].map((amount) => near(amount, -10_000n, -20_000n))).toEqual([false, true]);
    expect([200n, 201n, 1n].map((amount) => near(amount, 100n, 100n))).toEqual([true, false, true]);
  });

  test('a booking that two goals know goes to neither, unless one of them rejected it or takes no bookings', () => {
    const both = [...twoTags, ...twoTags.map((tag) => ({ ...tag, goalId: 'house' }))];
    const rejected = [{ goalId: 'fund', bookingId: 'next' }];
    expect(goalOf(candidate(), both, [fund, house])).toBeUndefined();
    expect(goalOf(candidate(), both, [fund, house], rejected)).toBe('house');
    expect(goalOf(candidate(), both, [fund, { ...house, archived: true }])).toBe('fund');
    expect(goalOf(candidate(), twoTags, [fund], rejected)).toBeUndefined();
    const onBoth = [...twoTags, ...twoTags.map((tag) => ({ ...tag, goalId: 'giro-goal' }))];
    expect(goalOf(candidate(), onBoth, [fund, onGiro])).toBeUndefined();
    expect(goalOf(candidate(), onBoth, [fund, { ...onGiro, accountId: null }])).toBe('fund');
  });
});
