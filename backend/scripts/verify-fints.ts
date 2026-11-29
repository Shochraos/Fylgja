import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IngScenario } from '../src/banking/fints/fake-ing-bank';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../src/banking/fints/ing-reader';
import { LocalStateStore } from '../src/banking/state-store';
import type { DeliverBatch, SyncBatch, SyncedBooking, SyncResult } from '../src/banking/sync';
import { syncAccount } from '../src/banking/sync';

const discard: DeliverBatch = () => {};

function fixtureReader(scenario: IngScenario) {
  return createIngReader(fakeIng, fakeIngBank(scenario).exchange, fakeNow);
}

function describeOutcome(result: SyncResult): string {
  return 'reason' in result && result.reason ? `${result.kind} (${result.reason})` : result.kind;
}

function completeCheck(label: string, result: SyncResult, passed: boolean): [string, boolean] {
  return result.kind === 'complete' ? [label, passed] : [`${label}: ${describeOutcome(result)}`, false];
}

function bookingMap(batch: SyncBatch | undefined): Map<string, SyncedBooking> {
  return new Map(batch?.bookings.map((booking) => [booking.id, booking]));
}

async function verify(directory: string): Promise<boolean> {
  const state = new LocalStateStore(join(directory, 'overlap'));
  const stored = new Map<string, SyncedBooking>();
  const batches: SyncBatch[] = [];
  const upsert: DeliverBatch = (batch) => {
    batches.push(batch);
    for (const booking of batch.bookings) stored.set(booking.id, booking);
  };
  const initial = await syncAccount(state, fakeWindow, fixtureReader('initial'), upsert);
  if (initial.kind !== 'complete') {
    console.error(`Initial read: ${describeOutcome(initial)}`);
    return false;
  }
  const initialBatch = batches[0];
  const initialBookings = bookingMap(initialBatch);
  const initialRetained =
    batches.length === 1 &&
    initial.added === 2 &&
    initialBatch?.bookings.length === 2 &&
    initialBatch.bookings.every((booking) => booking.amountMinor === -1234n) &&
    initialBookings.size === 2 &&
    Bun.deepEquals(initialBatch.newBookings, initialBatch.bookings);
  const checkpointPath = join(directory, 'overlap', 'state.json');
  const afterInitial = await readFile(checkpointPath).catch(() => undefined);
  if (!afterInitial) {
    console.error(`Initial checkpoint unavailable after ${describeOutcome(initial)} read`);
    return false;
  }
  const undelivered = await syncAccount(state, fakeWindow, fixtureReader('repeat'), () => {
    throw new Error('Synthetic storage failure');
  });
  const deliveryHeld =
    undelivered.kind === 'deliveryFailed' &&
    undelivered.reason === 'deliveryFailed' &&
    (await readFile(checkpointPath)).equals(afterInitial);
  const repeat = await syncAccount(state, fakeWindow, fixtureReader('repeat'), upsert);
  const replay = await syncAccount(state, fakeWindow, fixtureReader('repeat'), upsert);
  const [, repeatBatch, replayBatch] = batches;
  const overlapBookings = bookingMap(repeatBatch);
  const refund = repeatBatch?.newBookings[0];
  const overlapHeld =
    repeat.kind === 'complete' &&
    repeat.added === 1 &&
    repeatBatch?.bookings.length === 3 &&
    repeatBatch.newBookings.length === 1 &&
    refund?.amountMinor === 1n &&
    !initialBookings.has(refund.id) &&
    overlapBookings.size === 3 &&
    Bun.deepEquals(overlapBookings.get(refund.id), refund) &&
    [...initialBookings].every(([id, purchase]) => Bun.deepEquals(overlapBookings.get(id), purchase));
  const replayHeld =
    replay.kind === 'complete' &&
    replay.added === 0 &&
    replayBatch?.bookings.length === 3 &&
    replayBatch.newBookings.length === 0 &&
    Bun.deepEquals(bookingMap(replayBatch), overlapBookings);
  const empty = await syncAccount(new LocalStateStore(join(directory, 'empty')), fakeWindow, fixtureReader('empty'), discard);
  const checks = new Map<string, boolean>([
    ['Both initial purchases retained', initialRetained],
    [`delivery: ${describeOutcome(undelivered)}, checkpoint unchanged`, deliveryHeld],
    completeCheck('Overlapping read adds one booking', repeat, overlapHeld),
    completeCheck('Replaying the same period adds none', replay, replayHeld),
    ['Delivered bookings stored once by ID', batches.length === 3 && stored.size === 3 && Bun.deepEquals(stored, overlapBookings)],
    completeCheck('Confirmed empty period', empty, empty.kind === 'complete' && empty.bookings.length === 0),
  ]);
  const checkpoint = await readFile(checkpointPath);
  for (const [scenario, expected, reason] of [
    ['challenge', 'actionRequired', 'approvalRequired'],
    ['interrupted', 'incomplete', 'transportFailed'],
    ['malformed', 'incomplete', 'unexpectedError'],
  ] as const) {
    const result = await syncAccount(state, fakeWindow, fixtureReader(scenario), discard);
    checks.set(
      `${scenario}: ${describeOutcome(result)}, checkpoint unchanged`,
      result.kind === expected && result.reason === reason && (await readFile(checkpointPath)).equals(checkpoint),
    );
  }
  const rejected = await syncAccount(state, fakeWindow, fixtureReader('init-rejected'), discard);
  const next = fixtureReader('repeat');
  let attempted = false;
  const halted = await syncAccount(
    state,
    fakeWindow,
    (window, session) => {
      attempted = true;
      return next(window, session);
    },
    discard,
  );
  checks.set(
    `rejected login: ${describeOutcome(rejected)}, blocks the next read`,
    rejected.kind === 'authHalted' &&
      rejected.reason === 'initializationRefused' &&
      halted.kind === 'authHalted' &&
      !('reason' in halted) &&
      !attempted,
  );

  console.log('Synthetic FinTS verification (no bank connection)');
  if (repeat.kind === 'complete' && repeatBatch) {
    console.log('Booking date | Value date | Signed minor units | Currency');
    for (const row of repeatBatch.bookings) {
      console.log(`${row.bookingDate} | ${row.valueDate} | ${row.amountMinor} | ${row.currency}`);
    }
    console.log(`Booked balance: ${repeatBatch.balance.amountMinor} minor units (${repeatBatch.balance.currency})`);
  }
  for (const [label, passed] of checks) console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`);
  return [...checks.values()].every(Boolean);
}

async function main(args: string[]): Promise<number> {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--mode=synthetic')) {
    console.error('Usage: bun run verify:fints [--mode=synthetic]. Live access is not enabled.');
    return 2;
  }
  const directory = await mkdtemp(join(tmpdir(), 'finance-tracker-fixture-'));
  try {
    return (await verify(directory)) ? 0 : 1;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch {
    console.error('Synthetic verification failed. No banking diagnostics were printed.');
    process.exitCode = 1;
  }
}
