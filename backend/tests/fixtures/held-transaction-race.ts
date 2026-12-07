import type { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { RaceDatabase } from './user-lock-race';

export type Holder = Awaited<ReturnType<SQL['reserve']>>;

export type HolderEnd = 'commit' | 'rollback';

interface Run<T> {
  readonly outcome: Promise<PromiseSettledResult<T>>;
  readonly done: () => boolean;
}

function started<T>(run: Promise<T>): Run<T> {
  let done = false;
  const outcome = run
    .then(
      (value): PromiseSettledResult<T> => ({ status: 'fulfilled', value }),
      (reason: unknown): PromiseSettledResult<T> => ({ status: 'rejected', reason }),
    )
    .finally(() => {
      done = true;
    });
  return { outcome, done: () => done };
}

export async function waitersOrDone(sql: SQL, expected: number, done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;
    const [row]: { n: number }[] = await sql`
      select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= expected) return;
    await Bun.sleep(25);
  }
  throw new Error('no operation waited for a lock');
}

export function waitingForLocks(sql: SQL, expected: number): Promise<void> {
  return waitersOrDone(sql, expected, () => false);
}

export async function oneWhileHeld<T>(
  { db, sql }: RaceDatabase,
  hold: (holder: Holder) => Promise<unknown>,
  run: (db: Database) => Promise<T>,
  end: HolderEnd = 'commit',
): Promise<PromiseSettledResult<T>> {
  const holder = await sql.reserve();
  let open = false;
  let pending: Promise<unknown> | undefined;
  try {
    await holder`begin`;
    open = true;
    await hold(holder);
    const running = started(run(db));
    pending = running.outcome;
    await waitersOrDone(sql, 1, running.done);
    await holder.unsafe(end);
    open = false;
    return await running.outcome;
  } finally {
    if (open) await holder`rollback`;
    await pending;
    holder.release();
  }
}

export async function advisoryWaiters(sql: SQL): Promise<number> {
  const [row]: { n: number }[] = await sql`
    select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event = 'advisory'`;
  return row?.n ?? 0;
}

export async function raceWhileHeld<Left, Right>(
  { database, db, sql }: RaceDatabase,
  hold: (holder: Holder) => Promise<unknown>,
  left: (db: Database) => Promise<Left>,
  right: (db: Database) => Promise<Right>,
  end: HolderEnd = 'commit',
  beforeEnd: () => Promise<void> = async () => {},
): Promise<[PromiseSettledResult<Left>, PromiseSettledResult<Right>]> {
  const other = openDatabase(database);
  const holder = await sql.reserve();
  let open = false;
  const runs: Promise<unknown>[] = [];
  try {
    await holder`begin`;
    open = true;
    await hold(holder);
    const leftRun = started(left(db));
    runs.push(leftRun.outcome);
    await waitersOrDone(sql, 1, leftRun.done);
    const rightRun = started(right(other));
    runs.push(rightRun.outcome);
    await waitersOrDone(sql, 2, () => leftRun.done() || rightRun.done());
    await beforeEnd();
    await holder.unsafe(end);
    open = false;
    return [await leftRun.outcome, await rightRun.outcome];
  } finally {
    if (open) await holder`rollback`;
    await Promise.allSettled(runs);
    holder.release();
    await closeDatabase(other);
  }
}

function sqlStateOf(error: unknown): string {
  let current = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const { errno, cause } = current as { readonly errno?: unknown; readonly cause?: unknown };
    if (typeof errno === 'string') return errno;
    current = cause;
  }
  return 'unknown';
}

export type Outcome<T> = T | { readonly rejected: string };

export function outcomeOf<T>(result: PromiseSettledResult<T>): Outcome<T> {
  return result.status === 'fulfilled' ? result.value : { rejected: sqlStateOf(result.reason) };
}

export function outcomes<Left, Right>(
  results: readonly [PromiseSettledResult<Left>, PromiseSettledResult<Right>],
): [Outcome<Left>, Outcome<Right>] {
  return [outcomeOf(results[0]), outcomeOf(results[1])];
}

export function outcomeKinds(results: readonly PromiseSettledResult<{ readonly kind: string }>[]): string[] {
  return results
    .map(outcomeOf)
    .map((outcome) => ('kind' in outcome ? outcome.kind : `rejected ${outcome.rejected}`))
    .sort();
}
