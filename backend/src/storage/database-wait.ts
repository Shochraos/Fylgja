export interface WaitClock {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

export const databaseWait = { timeoutMs: 30_000, intervalMs: 1_000 } as const;

export const waitingForDatabase = 'Waiting up to 30 seconds for the database.';

export async function retryUntilReady<T>(
  attempt: () => Promise<T | undefined>,
  clock: WaitClock,
  onFirstFailure: () => void,
  stopRequested: () => boolean = () => false,
): Promise<T | undefined> {
  const start = clock.now();
  let failed = false;
  for (;;) {
    if (stopRequested()) return undefined;
    const value = await attempt();
    if (value !== undefined) return value;
    if (!failed) {
      failed = true;
      onFirstFailure();
    }
    const remaining = databaseWait.timeoutMs - (clock.now() - start);
    if (remaining <= 0 || stopRequested()) return undefined;
    await clock.sleep(Math.min(databaseWait.intervalMs, remaining));
  }
}
