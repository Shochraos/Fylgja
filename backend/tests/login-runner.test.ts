import { expect, test } from 'bun:test';
import type { RunKind } from '../src/storage/postgres-login-runs';
import { LoginRunner } from '../src/sync-jobs/login-runner';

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

function gatedRunner() {
  const gates = new Map<string, Gate>();
  const calls: string[] = [];
  const runner = new LoginRunner(async (loginId: string, kind: RunKind) => {
    calls.push(`${loginId}:${kind}`);
    const opened = gate();
    gates.set(loginId, opened);
    await opened.promise;
  });
  return { runner, calls, release: (loginId: string) => gates.get(loginId)?.open() };
}

test('a second start of the same login answers runInProgress while the first runs', async () => {
  const { runner, calls, release } = gatedRunner();
  expect(runner.start('login-a', 'sync')).toBe('started');
  expect(runner.start('login-a', 'listing')).toBe('runInProgress');
  expect(runner.running('login-a')).toBe('sync');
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
  expect(runner.running('login-a')).toBe('sync');
  expect(runner.running('login-b')).toBe('listing');
  release('login-b');
  await Bun.sleep(0);
  expect(runner.running('login-b')).toBeUndefined();
  expect(runner.running('login-a')).toBe('sync');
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
  const runner = new LoginRunner(() => new Promise(() => {}));
  runner.start('login-a', 'sync');
  const started = performance.now();
  await runner.settle(50);
  expect(performance.now() - started).toBeGreaterThanOrEqual(45);
  expect(runner.running('login-a')).toBe('sync');
});

test('settle resolves at once without running jobs', async () => {
  const runner = new LoginRunner(async () => {});
  const started = performance.now();
  await runner.settle(10_000);
  expect(performance.now() - started).toBeLessThan(1_000);
});

test('a job rejection is swallowed and frees the login', async () => {
  const runner = new LoginRunner(async () => {
    throw new Error('job failed');
  });
  expect(runner.start('login-a', 'sync')).toBe('started');
  await runner.settle(1_000);
  expect(runner.running('login-a')).toBeUndefined();
  expect(runner.start('login-a', 'sync')).toBe('started');
  await runner.settle(1_000);
});

test('a job that throws synchronously is swallowed and frees the login', async () => {
  const runner = new LoginRunner(() => {
    throw new Error('job failed');
  });
  expect(runner.start('login-a', 'sync')).toBe('started');
  await runner.settle(1_000);
  expect(runner.running('login-a')).toBeUndefined();
});
