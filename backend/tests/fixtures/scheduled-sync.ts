import { expect } from 'bun:test';
import { ingBankCode } from '../../src/banking/fints/ing-account-match';
import type { RunKind } from '../../src/banking/run-kind';
import type { ScheduledLogin } from '../../src/storage/postgres-scheduled-logins';
import type { StartResult } from '../../src/sync-jobs/login-runner';
import { ScheduledSync } from '../../src/sync-jobs/scheduled-sync';

export const minuteMs = 60_000;
export const dayMs = 86_400_000;
export const otherBank = '12345678';
export const beforeSix = '2026-03-10T04:59:00.000Z';
export const atSix = '2026-03-10T05:00:00.000Z';

export interface Gate {
  readonly promise: Promise<void>;
  readonly open: () => void;
}

export function gate(): Gate {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

export interface Armed {
  readonly callback: () => void;
  readonly ms: number;
  cancelled: boolean;
  fired: boolean;
}

export function fakeTimer() {
  const armed: Armed[] = [];
  const pending = () => armed.filter((entry) => !entry.cancelled && !entry.fired);
  return {
    armed,
    pending,
    fire: () => {
      const [entry] = pending();
      if (entry === undefined) throw new Error('no timer armed');
      entry.fired = true;
      entry.callback();
    },
    timer: {
      set(callback: () => void, ms: number): () => void {
        const entry: Armed = { callback, ms, cancelled: false, fired: false };
        armed.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
    },
  };
}

export function fakeClock(start: string) {
  let now = new Date(start).getTime();
  return {
    clock: () => new Date(now),
    set: (at: string | number) => {
      now = typeof at === 'number' ? at : new Date(at).getTime();
    },
  };
}

export function fakeRunner(busy: readonly string[] = []) {
  const starts: string[] = [];
  const jobs = new Map<string, Gate>();
  return {
    starts,
    release: (loginId: string) => jobs.get(loginId)?.open(),
    runner: {
      start(loginId: string, kind: RunKind): StartResult {
        if (busy.includes(loginId) || jobs.has(loginId)) return 'runInProgress';
        starts.push(`${loginId}:${kind}`);
        jobs.set(loginId, gate());
        return 'started';
      },
      finished(loginId: string): Promise<void> | undefined {
        return jobs.get(loginId)?.promise;
      },
    },
  };
}

export function login(id: string, overrides: Partial<ScheduledLogin> = {}): ScheduledLogin {
  return {
    id,
    bankCode: ingBankCode,
    webSignInConfirmedAt: new Date('2026-03-01T00:00:00.000Z'),
    syncTime: { hour: 6, minute: 0 },
    ...overrides,
  };
}

export function fixedLogins(list: readonly ScheduledLogin[]) {
  let reads = 0;
  return {
    reads: () => reads,
    logins: {
      candidates: async () => {
        reads += 1;
        return list;
      },
    },
  };
}

export async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++) await Bun.sleep(1);
  expect(condition()).toBe(true);
}

export function scheduler(options: {
  readonly runner: ReturnType<typeof fakeRunner>['runner'];
  readonly logins: { candidates: () => Promise<readonly ScheduledLogin[]> };
  readonly start?: string;
  readonly timer?: ReturnType<typeof fakeTimer>['timer'];
}) {
  const logs: string[] = [];
  const time = fakeClock(options.start ?? beforeSix);
  const sync = new ScheduledSync({
    runner: options.runner,
    logins: options.logins,
    clock: time.clock,
    timer: options.timer ?? fakeTimer().timer,
    log: (line) => logs.push(line),
  });
  sync.start();
  const tickAt = async (at: string | number): Promise<void> => {
    time.set(at);
    await sync.tick();
  };
  return { sync, logs, clock: time, tickAt };
}
