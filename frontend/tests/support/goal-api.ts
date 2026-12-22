import type { InferResponseType } from 'hono/client';
import type { Api } from '../../src/lib/api';
import type { MockApi, MockReply } from './mock-api';

// Goals in every state, and a stateful stand-in for the goal routes: writes change what the next read of the goals
// answers. Bodies are checked as the API checks them, with the same reasons.

export type GoalFixture = InferResponseType<Api['api']['goals']['$get'], 200>['goals'][number];

export const savingsAccount = { id: 'a2b3c4d5-6e7f-4a8b-9c0d-1e2f3a4b5c6d', displayName: 'Alpha Savings Account', source: 'bank' } as const;
export const savingsBox = { id: '5c3d4e5f-6a7b-4c8d-8e9f-1a2b3c4d5e6f', displayName: 'Alpha Savings Box', source: 'manual' } as const;

/** An open goal on tagged payments without a pace; `change` sets what a test is about. */
export function fixtureGoal(change: Partial<GoalFixture> = {}): GoalFixture {
  return {
    id: '1d000000-0000-4000-8000-000000000000',
    name: 'Alpha Fund',
    kind: 'elsewhere',
    currency: 'EUR',
    targetMinor: '200000',
    targetDay: null,
    startingMinor: '0',
    createdDay: '2026-06-01',
    archived: false,
    account: null,
    status: 'open',
    savedMinor: '50000',
    remainingMinor: '150000',
    thisMonthMinor: '0',
    neededPerMonthMinor: null,
    paceMinor: null,
    shortfallMinor: null,
    reachMonth: null,
    planMinor: null,
    tags: { user: 2, rule: 1 },
    rule: 'active',
    ...change,
  };
}

const goalId = (index: number) => `1d000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

/** One goal per state as seen on 14 December 2026, and an archived one. */
export const fixtureGoals: readonly GoalFixture[] = [
  fixtureGoal({
    id: goalId(1),
    name: 'Bicycle',
    kind: 'account',
    account: savingsAccount,
    status: 'behind',
    targetMinor: '180000',
    targetDay: '2027-05-31',
    savedMinor: '64000',
    remainingMinor: '116000',
    thisMonthMinor: '4000',
    neededPerMonthMinor: '20000',
    paceMinor: '12000',
    shortfallMinor: '48000',
    planMinor: '90000',
    tags: { user: 5, rule: 3 },
  }),
  fixtureGoal({
    id: goalId(2),
    name: 'Emergency fund',
    kind: 'balance',
    account: savingsAccount,
    targetMinor: '1500000',
    savedMinor: '1250000',
    remainingMinor: '250000',
    thisMonthMinor: '25000',
    paceMinor: '25000',
    reachMonth: '2027-10',
    tags: null,
    rule: null,
  }),
  fixtureGoal({
    id: goalId(3),
    name: 'Retirement plan',
    status: 'onTrack',
    targetMinor: '1200000',
    targetDay: '2028-12-31',
    savedMinor: '420000',
    remainingMinor: '780000',
    thisMonthMinor: '32000',
    neededPerMonthMinor: '32480',
    paceMinor: '32000',
    planMinor: '380000',
    tags: { user: 2, rule: 10 },
  }),
  fixtureGoal({
    id: goalId(4),
    name: 'Summer holiday',
    kind: 'balance',
    account: savingsBox,
    status: 'onTrack',
    targetMinor: '800000',
    targetDay: '2027-07-01',
    savedMinor: '500000',
    remainingMinor: '300000',
    thisMonthMinor: '50000',
    neededPerMonthMinor: '50000',
    paceMinor: '30000',
    planMinor: '430000',
    tags: null,
    rule: null,
  }),
  fixtureGoal({
    id: goalId(5),
    name: 'Tax payment',
    kind: 'balance',
    status: 'unavailable',
    targetMinor: '120000',
    savedMinor: null,
    remainingMinor: null,
    thisMonthMinor: null,
    tags: null,
    rule: null,
  }),
  fixtureGoal({
    id: goalId(6),
    name: 'Washing machine',
    status: 'overdue',
    targetMinor: '70000',
    targetDay: '2026-11-30',
    savedMinor: '56000',
    remainingMinor: '14000',
    paceMinor: '9000',
    tags: { user: 1, rule: 0 },
    rule: 'notEnoughTags',
  }),
  fixtureGoal({
    id: goalId(7),
    name: 'Laptop',
    archived: true,
    status: 'reached',
    targetMinor: '140000',
    savedMinor: '143500',
    remainingMinor: '0',
    tags: { user: 4, rule: 0 },
  }),
];

export interface GoalApi {
  /** The goal routes, for `mockApi`. */
  readonly handlers: MockApi;
  /** The goals as the next read lists them. */
  goals(): GoalFixture[];
}

const refused = (status: number, error: string): MockReply => ({ status, json: { error } });
const amount = /^(0|[1-9]\d*)$/;
const day = /^\d{4}-\d{2}-\d{2}$/;
const maxAmount = 10n ** 12n;
const latestDay = '2099-12-31';
const changeable = ['name', 'targetMinor', 'targetDay', 'startingMinor', 'archived', 'accountId'];
const fieldsOf: Readonly<Record<string, readonly string[]>> = {
  balance: ['kind', 'accountId', 'name', 'targetMinor', 'targetDay'],
  account: ['kind', 'accountId', 'name', 'targetMinor', 'targetDay', 'startingMinor'],
  elsewhere: ['kind', 'currency', 'name', 'targetMinor', 'targetDay', 'startingMinor'],
};

const isAmount = (value: unknown, min: bigint) =>
  typeof value === 'string' && amount.test(value) && BigInt(value) >= min && BigInt(value) <= maxAmount;

/** The reason the API answers for the first invalid field; `current` is the target day the goal already has. */
function reasonOf(body: Record<string, unknown>, today: string, current: string | null): string | undefined {
  const { name, targetMinor, targetDay, startingMinor } = body;
  if (name !== undefined && (typeof name !== 'string' || name.trim() === '' || [...name.trim()].length > 100)) return 'nameInvalid';
  if (targetMinor !== undefined && !isAmount(targetMinor, 1n)) return 'amountInvalid';
  if (startingMinor !== undefined && !isAmount(startingMinor, 0n)) return 'amountInvalid';
  if (targetDay === undefined || targetDay === null || targetDay === current) return undefined;
  return typeof targetDay === 'string' && day.test(targetDay) && targetDay >= today && targetDay <= latestDay ? undefined : 'dayInvalid';
}

export interface GoalApiOptions {
  /** The goals at the start; default one of each state. */
  readonly goals?: readonly GoalFixture[];
  /** The day target days are checked against. */
  readonly today?: string;
}

export function goalApi({ goals: initial = fixtureGoals, today = '2026-12-14' }: GoalApiOptions = {}): GoalApi {
  let goals = initial.map((goal) => ({ ...goal }));
  let created = 0;
  const sorted = () => [...goals].sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name, 'en'));
  const accountOf = (id: unknown): GoalFixture['account'] =>
    [savingsAccount, savingsBox].find((account) => account.id === id) ?? { id: String(id), displayName: 'Another account', source: 'bank' };

  const handlers: MockApi = {
    'GET /api/goals': () => ({ status: 200, json: { goals: sorted() } }),
    'POST /api/goals': ({ body }) => {
      const fields = body as Record<string, unknown>;
      const expected = fieldsOf[String(fields.kind)];
      if (expected === undefined || [...expected].sort().join() !== Object.keys(fields).sort().join())
        return refused(400, 'invalidRequest');
      const reason = reasonOf(fields, today, null);
      if (reason !== undefined) return refused(400, reason);
      created += 1;
      const starting = typeof fields.startingMinor === 'string' ? fields.startingMinor : '0';
      const goal = fixtureGoal({
        id: `1e000000-0000-4000-8000-${String(created).padStart(12, '0')}`,
        name: String(fields.name).trim(),
        kind: fields.kind as GoalFixture['kind'],
        currency: typeof fields.currency === 'string' ? fields.currency : 'EUR',
        targetMinor: String(fields.targetMinor),
        targetDay: fields.targetDay as string | null,
        startingMinor: starting,
        createdDay: today,
        account: fields.kind === 'elsewhere' ? null : accountOf(fields.accountId),
        savedMinor: starting,
        remainingMinor: String(BigInt(String(fields.targetMinor)) - BigInt(starting)),
        ...(fields.kind === 'balance' ? { tags: null, rule: null } : { tags: { user: 0, rule: 0 }, rule: 'notEnoughTags' }),
      });
      goals.push(goal);
      return { status: 201, json: { id: goal.id } };
    },
    'PATCH /api/goals/:id': ({ params, body }) => {
      const fields = body as Record<string, unknown>;
      const keys = Object.keys(fields);
      const goal = goals.find(({ id }) => id === params.id);
      if (goal === undefined) return refused(404, 'notFound');
      if (keys.length === 0 || keys.some((key) => !changeable.includes(key))) return refused(400, 'invalidRequest');
      const reason = reasonOf(fields, today, goal.targetDay);
      if (reason !== undefined) return refused(400, reason);
      const { accountId, ...change } = fields;
      const changed: GoalFixture = {
        ...goal,
        ...(change as Partial<GoalFixture>),
        ...(accountId === undefined ? {} : { account: accountOf(accountId) }),
      };
      goals = goals.map((item) => (item.id === goal.id ? changed : item));
      return { status: 204 };
    },
    'DELETE /api/goals/:id': ({ params }) => {
      if (!goals.some(({ id }) => id === params.id)) return refused(404, 'notFound');
      goals = goals.filter(({ id }) => id !== params.id);
      return { status: 204 };
    },
  };
  return { handlers, goals: sorted };
}
