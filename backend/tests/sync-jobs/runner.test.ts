import { describe, expect, test } from 'bun:test';
import type { RunKind } from '../../src/banking/run-kind';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { recoverLoginRun } from '../../src/sync-jobs/login-recovery';
import { LoginRunner } from '../../src/sync-jobs/login-runner';
import { newKey } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

interface Gate {
  readonly promise: Promise<void>;
  readonly open: () => void;
}

function gate(): Gate {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const firstStart = new Date('2026-02-01T12:00:00.000Z');
const unlimited = Number.POSITIVE_INFINITY;

function steppingClock() {
  let ticks = 0;
  return () => new Date(firstStart.getTime() + 1_000 * ticks++);
}

function at(seconds: number): Date {
  return new Date(firstStart.getTime() + 1_000 * seconds);
}

function gatedRunner(capacity = unlimited) {
  const gates = new Map<string, Gate>();
  const calls: string[] = [];
  const runner = new LoginRunner(
    async (loginId: string, kind: RunKind) => {
      calls.push(`${loginId}:${kind}`);
      const opened = gate();
      gates.set(loginId, opened);
      await opened.promise;
    },
    steppingClock(),
    capacity,
  );
  return { runner, calls, release: (loginId: string) => gates.get(loginId)?.open() };
}

describe('run capacity', () => {
  test('only as many jobs as the capacity run at once, and the others wait in start order while counting as running', async () => {
    const { runner, calls, release } = gatedRunner(2);
    for (const loginId of ['login-a', 'login-b', 'login-c', 'login-d']) expect(runner.start(loginId, 'sync')).toBe('started');
    await Bun.sleep(0);
    expect(calls).toEqual(['login-a:sync', 'login-b:sync']);
    expect(runner.running('login-d')).toEqual({ kind: 'sync', startedAt: at(3) });
    expect(runner.start('login-d', 'listing')).toBe('runInProgress');
    expect(await runner.exclusive('login-c', async () => 'ran')).toBe('runInProgress');
    release('login-a');
    await runner.finished('login-a');
    await Bun.sleep(0);
    expect(calls).toEqual(['login-a:sync', 'login-b:sync', 'login-c:sync']);
    release('login-c');
    await runner.finished('login-c');
    await Bun.sleep(0);
    expect(calls).toEqual(['login-a:sync', 'login-b:sync', 'login-c:sync', 'login-d:sync']);
    release('login-b');
    release('login-d');
    await runner.settle(1_000);
    expect(['login-a', 'login-b', 'login-c', 'login-d'].map((loginId) => runner.running(loginId))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  test('a failed job frees its place for the next one', async () => {
    const calls: string[] = [];
    const runner = new LoginRunner(
      async (loginId: string) => {
        calls.push(loginId);
        throw new Error('job failed');
      },
      steppingClock(),
      1,
    );
    expect(runner.start('login-a', 'sync')).toBe('started');
    expect(runner.start('login-b', 'sync')).toBe('started');
    await runner.settle(1_000);
    expect(calls).toEqual(['login-a', 'login-b']);
  });
});

describe('one run per login', () => {
  test('a second start of the same login answers runInProgress while the first runs and leaves its kind and start time', async () => {
    const { runner, calls, release } = gatedRunner();
    expect(runner.running('login-a')).toBeUndefined();
    expect(runner.start('login-a', 'sync')).toBe('started');
    expect(runner.start('login-a', 'listing')).toBe('runInProgress');
    expect(runner.running('login-a')).toEqual({ kind: 'sync', startedAt: at(0) });
    runner.running('login-a')?.startedAt.setTime(0);
    expect(runner.running('login-a')?.startedAt).toEqual(at(0));
    await Bun.sleep(0);
    expect(calls).toEqual(['login-a:sync']);
    release('login-a');
    await runner.settle(1_000);
    expect(runner.running('login-a')).toBeUndefined();
    expect(runner.start('login-a', 'listing')).toBe('started');
    expect(runner.running('login-a')).toEqual({ kind: 'listing', startedAt: at(1) });
    await Bun.sleep(0);
    release('login-a');
    await runner.settle(1_000);
    expect(calls).toEqual(['login-a:sync', 'login-a:listing']);
  });

  test('another login runs in parallel', async () => {
    const { runner, calls, release } = gatedRunner();
    expect(runner.start('login-a', 'sync')).toBe('started');
    expect(runner.start('login-b', 'listing')).toBe('started');
    await Bun.sleep(0);
    expect(calls).toEqual(['login-a:sync', 'login-b:listing']);
    expect(runner.running('login-a')).toEqual({ kind: 'sync', startedAt: at(0) });
    expect(runner.running('login-b')).toEqual({ kind: 'listing', startedAt: at(1) });
    release('login-b');
    await Bun.sleep(0);
    expect(runner.running('login-b')).toBeUndefined();
    expect(runner.running('login-a')).toEqual({ kind: 'sync', startedAt: at(0) });
    release('login-a');
    await runner.settle(1_000);
  });

  test('a job that rejects or throws synchronously is swallowed, frees the login and resolves finished', async () => {
    for (const job of [
      async () => {
        throw new Error('job failed');
      },
      () => {
        throw new Error('job failed');
      },
    ]) {
      const runner = new LoginRunner(job, steppingClock(), unlimited);
      expect(runner.start('login-a', 'sync')).toBe('started');
      await runner.finished('login-a');
      expect(runner.running('login-a')).toBeUndefined();
      expect(runner.start('login-a', 'sync')).toBe('started');
      await runner.settle(1_000);
      expect(runner.running('login-a')).toBeUndefined();
    }
  });

  test('finished resolves after the running job ends and is undefined when the login is idle', async () => {
    const { runner, release } = gatedRunner();
    expect(runner.finished('login-a')).toBeUndefined();
    expect(runner.start('login-a', 'sync')).toBe('started');
    let ended = false;
    const finished = runner.finished('login-a')?.then(() => {
      ended = true;
    });
    expect(finished).toBeDefined();
    expect(runner.finished('login-b')).toBeUndefined();
    await Bun.sleep(1);
    expect(ended).toBe(false);
    release('login-a');
    await finished;
    expect(ended).toBe(true);
    expect(runner.finished('login-a')).toBeUndefined();
  });
});

describe('shutdown wait', () => {
  test('settle resolves after the running jobs end, after its timeout when a job hangs, and at once without jobs', async () => {
    const { runner, release } = gatedRunner();
    runner.start('login-a', 'sync');
    runner.start('login-b', 'sync');
    let settled = false;
    const settling = runner.settle(10_000).then(() => {
      settled = true;
    });
    await Bun.sleep(5);
    expect(settled).toBe(false);
    release('login-a');
    await Bun.sleep(5);
    expect(settled).toBe(false);
    release('login-b');
    await settling;
    expect(settled).toBe(true);

    const hanging = new LoginRunner(() => new Promise(() => {}), steppingClock(), unlimited);
    hanging.start('login-a', 'sync');
    const started = performance.now();
    await hanging.settle(50);
    expect(performance.now() - started).toBeGreaterThanOrEqual(45);
    expect(hanging.running('login-a')).toEqual({ kind: 'sync', startedAt: at(0) });

    const idle = new LoginRunner(async () => {}, steppingClock(), unlimited);
    const idleStarted = performance.now();
    await idle.settle(10_000);
    expect(performance.now() - idleStarted).toBeLessThan(1_000);
  });
});

describe('server stop', () => {
  test('stop waits for the running jobs and never starts a job that still waits for its turn or comes later', async () => {
    const { runner, calls, release } = gatedRunner(1);
    expect(runner.start('login-a', 'sync')).toBe('started');
    expect(runner.start('login-b', 'sync')).toBe('started');
    await Bun.sleep(0);
    const stopping = runner.stop(200);
    release('login-a');
    await stopping;
    release('login-b');
    expect(runner.start('login-c', 'sync')).toBe('started');
    for (const loginId of ['login-b', 'login-c']) {
      await Bun.sleep(5);
      release(loginId);
    }
    await runner.settle(1_000);
    expect(calls).toEqual(['login-a:sync']);
    expect(['login-a', 'login-b', 'login-c'].map((loginId) => runner.running(loginId))).toEqual([undefined, undefined, undefined]);
  });
});

describe('a stop in the tick that hands over a turn', () => {
  test('the job that was just handed the turn does not start', async () => {
    const calls: string[] = [];
    const first = Promise.withResolvers<void>();
    const runner = new LoginRunner(
      (loginId: string) => {
        calls.push(loginId);
        return loginId === 'login-a' ? first.promise : Promise.resolve();
      },
      steppingClock(),
      1,
    );
    expect(runner.start('login-a', 'sync')).toBe('started');
    expect(runner.start('login-b', 'sync')).toBe('started');
    await Bun.sleep(0);
    first.resolve();
    queueMicrotask(() => void runner.stop(200));
    await runner.settle(1_000);
    expect(calls).toEqual(['login-a']);
    expect(runner.running('login-b')).toBeUndefined();
  });
});

describe('exclusive writes', () => {
  test('an exclusive operation refuses runs and other exclusive operations until it ends, and is refused while a run holds the login', async () => {
    const { runner, calls, release } = gatedRunner();
    const held = gate();
    let worked = 0;
    const saving = runner.exclusive('login-a', async () => {
      worked += 1;
      await held.promise;
      return 'saved';
    });
    expect(runner.start('login-a', 'sync')).toBe('runInProgress');
    expect(await runner.exclusive('login-a', async () => 'second')).toBe('runInProgress');
    expect(runner.running('login-a')).toBeUndefined();
    expect(runner.start('login-b', 'sync')).toBe('started');
    expect(
      await runner.exclusive('login-b', async () => {
        worked += 1;
        return 'saved';
      }),
    ).toBe('runInProgress');
    held.open();
    expect(await saving).toBe('saved');
    expect(worked).toBe(1);
    expect(runner.start('login-a', 'listing')).toBe('started');
    await Bun.sleep(0);
    release('login-a');
    release('login-b');
    await runner.settle(1_000);
    expect(calls).toEqual(['login-b:sync', 'login-a:listing']);
    expect(await runner.exclusive('login-b', async () => 'saved')).toBe('saved');
  });

  test('an exclusive operation over several logins refuses runs and exclusive operations on any of them, and is refused while one runs', async () => {
    const { runner, calls, release } = gatedRunner();
    const held = gate();
    let worked = 0;
    const work = async () => {
      worked += 1;
      return 'deleted';
    };
    const deleting = runner.exclusiveAll(['login-a', 'login-b', 'login-a'], async () => {
      worked += 1;
      await held.promise;
      return 'deleted';
    });
    expect(runner.start('login-a', 'sync')).toBe('runInProgress');
    expect(runner.start('login-b', 'listing')).toBe('runInProgress');
    expect(await runner.exclusive('login-b', async () => 'saved')).toBe('runInProgress');
    expect(await runner.exclusiveAll(['login-c', 'login-a'], async () => 'other')).toBe('runInProgress');
    expect(runner.start('login-c', 'sync')).toBe('started');
    expect(await runner.exclusiveAll(['login-d', 'login-c'], work)).toBe('runInProgress');
    held.open();
    expect(await deleting).toBe('deleted');
    expect(worked).toBe(1);
    expect(runner.start('login-a', 'sync')).toBe('started');
    expect(runner.start('login-b', 'sync')).toBe('started');
    await Bun.sleep(0);
    for (const loginId of ['login-a', 'login-b', 'login-c']) release(loginId);
    await runner.settle(1_000);
    expect(calls).toEqual(['login-c:sync', 'login-a:sync', 'login-b:sync']);
    expect(await runner.exclusiveAll(['login-a', 'login-b'], work)).toBe('deleted');
    expect(await runner.exclusiveAll([], work)).toBe('deleted');
    expect(worked).toBe(3);
  });

  test('an exclusive operation that throws releases its logins and passes the error on', async () => {
    const runner = new LoginRunner(async () => {}, steppingClock(), unlimited);
    await expect(
      runner.exclusive('login-a', async () => {
        throw new Error('save failed');
      }),
    ).rejects.toThrow('save failed');
    await expect(
      runner.exclusiveAll(['login-b', 'login-c'], async () => {
        throw new Error('delete failed');
      }),
    ).rejects.toThrow('delete failed');
    for (const loginId of ['login-a', 'login-b', 'login-c']) expect(runner.start(loginId, 'sync')).toBe('started');
    await runner.settle(1_000);
  });
});

describe.skipIf(!databaseAvailable)('recovery of an interrupted run', () => {
  test('an unknown or malformed login id answers stateUnreadable', async () => {
    const key = await newKey();
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        for (const loginId of [crypto.randomUUID(), 'not-a-uuid', crypto.randomUUID().toUpperCase()]) {
          expect(await recoverLoginRun(db, key, loginId)).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        }
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
