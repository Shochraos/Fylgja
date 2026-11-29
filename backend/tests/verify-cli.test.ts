import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureCanary } from '../src/banking/fints/synthetic';

const command = fileURLToPath(new URL('../scripts/verify-fints.ts', import.meta.url));

function verify(args: string[]) {
  return Bun.spawnSync([process.execPath, '--no-env-file', command, ...args], {
    env: { TMPDIR: tmpdir() }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
}

test('without arguments the verifier displays only its fixture run', () => {
  const { exitCode, stdout, stderr } = verify([]);
  expect(exitCode).toBe(0);
  expect(stderr.toString()).toBe('');
  expect(stdout.toString()).toContain('Synthetic FinTS verification');
  expect(stdout.toString()).toContain('Signed minor units');
  expect(stdout.toString()).toContain('PASS  Overlapping read adds one booking');
  expect(stdout.toString()).toContain('Booked balance: 7533 minor units (EUR)');
  expect(stdout.toString()).toContain('PASS  interrupted: incomplete, checkpoint unchanged');
  expect(stdout.toString()).toContain('PASS  Delivered bookings stored once by ID');
  expect(stdout.toString()).toContain('PASS  Failed delivery: checkpoint unchanged');
  expect(stdout.toString()).not.toContain(fixtureCanary);
  expect(stdout.toString()).not.toContain('FAIL');
});

test.each(['--mode=live-init', '--mode=live-repeat', 'synthetic-private-argument'])('refuses unsupported arguments before reading state: %s', (arg) => {
  const { exitCode, stdout, stderr } = verify([arg]);
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toContain('Live access is not enabled.');
  expect(stderr.toString()).not.toContain(arg);
});

test('fresh processes resume the fixture session with stdin closed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-repeat-'));
  try {
    for (const [scenario, expectedAdded] of [['initial', 2], ['repeat', 1], ['repeat', 0]] as const) {
      const script = `
        import { LocalStateStore } from './src/banking/state-store';
        import { syncAccount } from './src/banking/sync';
        import { syntheticReader } from './src/banking/fints/synthetic';
        const result = await syncAccount(new LocalStateStore(${JSON.stringify(directory)}),
          { accountKey: 'demo', from: '2026-01-01', to: '2026-01-31' }, syntheticReader('${scenario}'), () => {});
        if (result.kind !== 'complete') process.exit(1);
        console.log(result.added);
      `;
      const child = Bun.spawnSync([process.execPath, '--no-env-file', '--eval', script], {
        cwd: fileURLToPath(new URL('../', import.meta.url)), env: {}, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
      });
      expect(child.exitCode).toBe(0);
      expect(child.stderr.toString()).toBe('');
      expect(child.stdout.toString().trim()).toBe(String(expectedAdded));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
