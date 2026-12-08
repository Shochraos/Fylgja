import { expect, test } from 'bun:test';
import type { RunKind } from '../../src/banking/run-kind';
import { LoginRunner } from '../../src/sync-jobs/login-runner';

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

function steppingClock() {
  let ticks = 0;
  return () => new Date(firstStart.getTime() + 1_000 * ticks++);
}

function at(seconds: number): Date {
  return new Date(firstStart.getTime() + 1_000 * seconds);
}

function gatedRunner() {
  const gates = new Map<string, Gate>();
  const calls: string[] = [];
  const runner = new LoginRunner(async (loginId: string, kind: RunKind) => {
    calls.push(`${loginId}:${kind}`);
    const opened = gate();
    gates.set(loginId, opened);
    await opened.promise;
  }, steppingClock());
  return { runner, calls, release: (loginId: string) => gates.get(loginId)?.open() };
}

test('a second start of the same login answers runInProgress while the first runs', async () => {
  const { runner, calls, release } = gatedRunner();
  expect(runner.start('login-a', 'sync')).toBe('started');
  expect(runner.start('login-a', 'listing')).toBe('runInProgress');
  expect(runner.running('login-a')).toEqual({ kind: 'sync', startedAt: at(0) });
  await Bun.sleep(0);
  expect(calls).toEqual(['login-a:sync']);
  release('login-a');
  await runner.settle(1_000);
  expect(runner.running('login-a')).toBeUndefined();
  expect(runner.start('login-a', 'listing')).toBe('started');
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

test('settle resolves after the running jobs end', async () => {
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
});

test('settle resolves after the timeout when a job hangs', async () => {
  const runner = new LoginRunner(() => new Promise(() => {}), steppingClock());
  runner.start('login-a', 'sync');
  const started = performance.now();
  await runner.settle(50);
  expect(performance.now() - started).toBeGreaterThanOrEqual(45);
  expect(runner.running('login-a')).toEqual({ kind: 'sync', startedAt: at(0) });
});

test('settle resolves at once without running jobs', async () => {
  const runner = new LoginRunner(async () => {}, steppingClock());
  const started = performance.now();
  await runner.settle(10_000);
  expect(performance.now() - started).toBeLessThan(1_000);
});

test('a job rejection is swallowed and frees the login', async () => {
  const runner = new LoginRunner(async () => {
    throw new Error('job failed');
  }, steppingClock());
  expect(runner.start('login-a', 'sync')).toBe('started');
  await runner.settle(1_000);
  expect(runner.running('login-a')).toBeUndefined();
  expect(runner.start('login-a', 'sync')).toBe('started');
  await runner.settle(1_000);
});

test('a job that throws synchronously is swallowed and frees the login', async () => {
  const runner = new LoginRunner(() => {
    throw new Error('job failed');
  }, steppingClock());
  expect(runner.start('login-a', 'sync')).toBe('started');
  await runner.settle(1_000);
  expect(runner.running('login-a')).toBeUndefined();
});

test('a run keeps the clock time of its start until it ends, and a refused start leaves it unchanged', async () => {
  const { runner, release } = gatedRunner();
  expect(runner.running('login-a')).toBeUndefined();
  expect(runner.start('login-a', 'sync')).toBe('started');
  expect(runner.start('login-a', 'listing')).toBe('runInProgress');
  expect(runner.running('login-a')).toEqual({ kind: 'sync', startedAt: at(0) });
  await Bun.sleep(0);
  release('login-a');
  await runner.settle(1_000);
  expect(runner.start('login-a', 'listing')).toBe('started');
  expect(runner.running('login-a')).toEqual({ kind: 'listing', startedAt: at(1) });
  await Bun.sleep(0);
  release('login-a');
  await runner.settle(1_000);
});

test('the start time a caller reads cannot change the running job', async () => {
  const { runner, release } = gatedRunner();
  runner.start('login-a', 'sync');
  runner.running('login-a')?.startedAt.setTime(0);
  expect(runner.running('login-a')?.startedAt).toEqual(at(0));
  await Bun.sleep(0);
  release('login-a');
  await runner.settle(1_000);
});

test('an exclusive operation refuses runs and other exclusive operations until it ends', async () => {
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
  held.open();
  expect(await saving).toBe('saved');
  expect(worked).toBe(1);
  expect(runner.start('login-a', 'listing')).toBe('started');
  await Bun.sleep(0);
  release('login-a');
  release('login-b');
  await runner.settle(1_000);
  expect(calls).toEqual(['login-b:sync', 'login-a:listing']);
});

test('an exclusive operation is refused while a run holds the login and does not run its work', async () => {
  const { runner, release } = gatedRunner();
  expect(runner.start('login-a', 'sync')).toBe('started');
  let worked = 0;
  expect(
    await runner.exclusive('login-a', async () => {
      worked += 1;
      return 'saved';
    }),
  ).toBe('runInProgress');
  expect(worked).toBe(0);
  await Bun.sleep(0);
  release('login-a');
  await runner.settle(1_000);
  expect(await runner.exclusive('login-a', async () => 'saved')).toBe('saved');
});

test('an exclusive operation that throws releases the login and passes the error on', async () => {
  const runner = new LoginRunner(async () => {}, steppingClock());
  await expect(
    runner.exclusive('login-a', async () => {
      throw new Error('save failed');
    }),
  ).rejects.toThrow('save failed');
  expect(runner.start('login-a', 'sync')).toBe('started');
  await runner.settle(1_000);
});

test('an exclusive operation over several logins refuses runs and exclusive operations on any of them until it ends', async () => {
  const { runner, calls, release } = gatedRunner();
  const held = gate();
  let worked = 0;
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
  held.open();
  expect(await deleting).toBe('deleted');
  expect(worked).toBe(1);
  expect(runner.start('login-a', 'sync')).toBe('started');
  expect(runner.start('login-b', 'sync')).toBe('started');
  await Bun.sleep(0);
  for (const loginId of ['login-a', 'login-b', 'login-c']) release(loginId);
  await runner.settle(1_000);
  expect(calls).toEqual(['login-c:sync', 'login-a:sync', 'login-b:sync']);
});

test('an exclusive operation over several logins is refused without running its work while one of them runs', async () => {
  const { runner, release } = gatedRunner();
  expect(runner.start('login-b', 'sync')).toBe('started');
  let worked = 0;
  const work = async () => {
    worked += 1;
    return 'deleted';
  };
  expect(await runner.exclusiveAll(['login-a', 'login-b'], work)).toBe('runInProgress');
  expect(worked).toBe(0);
  expect(runner.start('login-a', 'sync')).toBe('started');
  await Bun.sleep(0);
  release('login-a');
  release('login-b');
  await runner.settle(1_000);
  expect(await runner.exclusiveAll(['login-a', 'login-b'], work)).toBe('deleted');
  expect(await runner.exclusiveAll([], work)).toBe('deleted');
});

test('an exclusive operation over several logins that throws releases every login', async () => {
  const runner = new LoginRunner(async () => {}, steppingClock());
  await expect(
    runner.exclusiveAll(['login-a', 'login-b'], async () => {
      throw new Error('delete failed');
    }),
  ).rejects.toThrow('delete failed');
  expect(runner.start('login-a', 'sync')).toBe('started');
  expect(runner.start('login-b', 'sync')).toBe('started');
  await runner.settle(1_000);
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

test('finished resolves when the job fails', async () => {
  const runner = new LoginRunner(async () => {
    throw new Error('job failed');
  }, steppingClock());
  runner.start('login-a', 'sync');
  await runner.finished('login-a');
  expect(runner.running('login-a')).toBeUndefined();
});
