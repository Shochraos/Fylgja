import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syntheticReader } from '../src/banking/fints/synthetic';
import { LocalStateStore } from '../src/banking/state-store';
import { syncAccount } from '../src/banking/sync';
import type { DeliverBatch, SyncedBooking } from '../src/banking/sync';

const window = { accountKey: 'demo', from: '2026-01-01', to: '2026-01-31' } as const;
const discard: DeliverBatch = () => {};

async function verify(directory: string): Promise<boolean> {
  const state = new LocalStateStore(join(directory, 'overlap'));
  const stored = new Map<string, SyncedBooking>();
  const upsert: DeliverBatch = ({ bookings }) => {
    for (const booking of bookings) stored.set(booking.id, booking);
  };
  const initial = await syncAccount(state, window, syntheticReader('initial'), upsert);
  const checkpointPath = join(directory, 'overlap', 'state.json');
  const afterInitial = await readFile(checkpointPath);
  const undelivered = await syncAccount(state, window, syntheticReader('repeat'), () => {
    throw new Error('Synthetic storage failure');
  });
  const deliveryHeld = undelivered.kind === 'deliveryFailed' && (await readFile(checkpointPath)).equals(afterInitial);
  const repeat = await syncAccount(state, window, syntheticReader('repeat'), upsert);
  const replay = await syncAccount(state, window, syntheticReader('repeat'), upsert);
  const checks = new Map<string, boolean>([
    ['Both initial purchases retained', initial.kind === 'complete' && initial.added === 2 && initial.bookings.length === 2],
    ['Failed delivery: checkpoint unchanged', deliveryHeld],
    ['Overlapping read adds one booking', repeat.kind === 'complete' && repeat.added === 1 && repeat.bookings.length === 3],
    ['Replaying the same period adds none', replay.kind === 'complete' && replay.added === 0 && replay.bookings.length === 3],
    ['Delivered bookings stored once by ID', stored.size === 3],
  ]);

  const empty = await syncAccount(new LocalStateStore(join(directory, 'empty')), window, syntheticReader('empty'), discard);
  checks.set('Confirmed empty period', empty.kind === 'complete' && empty.bookings.length === 0);
  const checkpoint = await readFile(checkpointPath);
  for (const [scenario, expected] of [['challenge', 'actionRequired'], ['interrupted', 'incomplete'], ['parseError', 'incomplete']] as const) {
    const result = await syncAccount(state, window, syntheticReader(scenario), discard);
    checks.set(`${scenario}: ${expected}, checkpoint unchanged`, result.kind === expected && (await readFile(checkpointPath)).equals(checkpoint));
  }
  const rejected = await syncAccount(state, window, syntheticReader('authRejected'), discard);
  let attempted = false;
  const halted = await syncAccount(state, window, async () => {
    attempted = true;
    return { kind: 'failed', authRejected: false };
  }, discard);
  checks.set('Rejected login blocks the next read', rejected.kind === 'authHalted' && halted.kind === 'authHalted' && !attempted);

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
