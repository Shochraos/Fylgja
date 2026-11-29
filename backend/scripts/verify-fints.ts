import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../src/banking/fints/fake-ing-bank';
import type { IngScenario } from '../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../src/banking/fints/ing-reader';
import { LocalStateStore } from '../src/banking/state-store';
import { syncAccount } from '../src/banking/sync';
import type { DeliverBatch, SyncedBooking, SyncResult } from '../src/banking/sync';

const discard: DeliverBatch = () => {};

function fixtureReader(scenario: IngScenario) {
  return createIngReader(fakeIng, fakeIngBank(scenario).exchange, fakeNow);
}

function describeOutcome(result: SyncResult): string {
  return 'reason' in result && result.reason ? `${result.kind} (${result.reason})` : result.kind;
}

async function verify(directory: string): Promise<boolean> {
  const state = new LocalStateStore(join(directory, 'overlap'));
  const stored = new Map<string, SyncedBooking>();
  const upsert: DeliverBatch = ({ bookings }) => {
    for (const booking of bookings) stored.set(booking.id, booking);
  };
  const initial = await syncAccount(state, fakeWindow, fixtureReader('initial'), upsert);
  const checkpointPath = join(directory, 'overlap', 'state.json');
  const afterInitial = await readFile(checkpointPath);
  const undelivered = await syncAccount(state, fakeWindow, fixtureReader('repeat'), () => {
    throw new Error('Synthetic storage failure');
  });
  const deliveryHeld =
    undelivered.kind === 'deliveryFailed' &&
    undelivered.reason === 'deliveryFailed' &&
    (await readFile(checkpointPath)).equals(afterInitial);
  const repeat = await syncAccount(state, fakeWindow, fixtureReader('repeat'), upsert);
  const replay = await syncAccount(state, fakeWindow, fixtureReader('repeat'), upsert);
  const checks = new Map<string, boolean>([
    ['Both initial purchases retained', initial.kind === 'complete' && initial.added === 2 && initial.bookings.length === 2],
    [`delivery: ${describeOutcome(undelivered)}, checkpoint unchanged`, deliveryHeld],
    [
      'Overlapping read adds one booking',
      repeat.kind === 'complete' && repeat.added === 1 && repeat.bookings.length === 3 && repeat.newBookings[0]?.amountMinor === 1n,
    ],
    ['Replaying the same period adds none', replay.kind === 'complete' && replay.added === 0 && replay.bookings.length === 3],
    ['Delivered bookings stored once by ID', stored.size === 3],
  ]);

  const empty = await syncAccount(new LocalStateStore(join(directory, 'empty')), fakeWindow, fixtureReader('empty'), discard);
  checks.set('Confirmed empty period', empty.kind === 'complete' && empty.bookings.length === 0);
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
  if (repeat.kind === 'complete') {
    console.log('Booking date | Value date | Signed minor units | Currency');
    for (const row of repeat.bookings) {
      console.log(`${row.bookingDate} | ${row.valueDate} | ${row.amountMinor} | ${row.currency}`);
    }
    console.log(`Booked balance: ${repeat.balance.amountMinor} minor units (${repeat.balance.currency})`);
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
