import { expect } from 'bun:test';
import type { SQL } from 'bun';
import type { TagSource } from '../../src/goals/goal-kinds';
import type { ApiServer } from './api-server';
import { call, createdId, expectAnswer } from './manual-api';
import { type Member, seedBankAccount, seedBankRead, seedLogin } from './net-worth-data';
import type { SeededBooking } from './read-api-data';

export interface GoalJson {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly [key: string]: unknown;
}

export const noFigures = {
  savedMinor: null,
  remainingMinor: null,
  thisMonthMinor: null,
  neededPerMonthMinor: null,
  paceMinor: null,
  shortfallMinor: null,
  reachMonth: null,
  planMinor: null,
};

export const fund = { kind: 'elsewhere', currency: 'EUR', name: 'Fund', targetMinor: '100000', targetDay: null, startingMinor: '0' };

export const savedMonthly: readonly SeededBooking[] = [
  { bookingDate: '2026-09-15', amountMinor: 10_000n },
  { bookingDate: '2026-10-15', amountMinor: 10_000n },
  { bookingDate: '2026-11-15', amountMinor: 10_000n },
  { bookingDate: '2026-12-02', amountMinor: 5_000n },
];

export function onBalance(accountId: string, change: Record<string, unknown> = {}) {
  return { kind: 'balance', accountId, name: 'Buffer', targetMinor: '200000', targetDay: null, ...change };
}

export function onAccount(accountId: string, change: Record<string, unknown> = {}) {
  return { kind: 'account', accountId, name: 'Holiday', targetMinor: '50000', targetDay: null, startingMinor: '5000', ...change };
}

export async function created(server: ApiServer, user: Member, body: unknown): Promise<string> {
  return createdId(await call(server, 'POST', '/api/goals', user.cookie, body));
}

export async function listed(server: ApiServer, user: Member): Promise<GoalJson[]> {
  const response = await call(server, 'GET', '/api/goals', user.cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { goals: GoalJson[] }).goals;
}

export async function changed(server: ApiServer, user: Member, id: string, change: unknown): Promise<void> {
  await expectAnswer(await call(server, 'PATCH', `/api/goals/${id}`, user.cookie, change), 204);
}

/** A bank account read from 1 August to 3 December 2026 that closes at 1,000.00. */
export async function seedSavings(sql: SQL, userId: string, key: string, currency = 'EUR'): Promise<string> {
  const loginId = await seedLogin(sql, userId, `${key}-login`);
  const accountId = await seedBankAccount(sql, userId, { loginId, key, currency });
  await seedBankRead(sql, accountId, {
    from: '2026-08-01',
    to: '2026-12-03',
    closingMinor: 100_000n,
    currentMinor: 100_000n,
    finishedAt: '2026-12-04T06:00:00Z',
  });
  return accountId;
}

/** Asks for a run on the goal and waits for its end. */
export async function matched(server: ApiServer, user: Member, goalId: string): Promise<number | null> {
  await expectAnswer(await call(server, 'POST', `/api/goals/${goalId}/match`, user.cookie), 202);
  return endedMatch(server, user, goalId);
}

/** How many bookings the last run on the goal tagged, once it has ended. */
export async function endedMatch(server: ApiServer, user: Member, goalId: string): Promise<number | null> {
  for (let attempt = 0; attempt < 1_500; attempt += 1) {
    const response = await call(server, 'GET', `/api/goals/${goalId}/match`, user.cookie);
    expect(response.status).toBe(200);
    const state = (await response.json()) as { running: boolean; tagged: number | null };
    if (!state.running) return state.tagged;
    await Bun.sleep(20);
  }
  throw new Error('the run did not end');
}

export async function tag(
  sql: SQL,
  user: Member,
  goalId: string,
  bookingId: string | undefined,
  source: TagSource = 'user',
): Promise<void> {
  if (bookingId === undefined) throw new Error('no booking');
  await sql`insert into goal_bookings (user_id, booking_id, goal_id, source) values (${user.userId}, ${bookingId}, ${goalId}, ${source})`;
}
