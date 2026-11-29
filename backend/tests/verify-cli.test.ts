import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeIng, privateCanary } from '../src/banking/fints/fake-ing-bank';

const command = fileURLToPath(new URL('../scripts/verify-fints.ts', import.meta.url));

function verify(args: string[]) {
  return Bun.spawnSync([process.execPath, '--no-env-file', command, ...args], {
    env: { TMPDIR: tmpdir() },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

test.each([
  ['default', []],
  ['explicit synthetic', ['--mode=synthetic']],
] as const)('%s mode displays exactly the ING fixture run', (_mode, args) => {
  const { exitCode, stdout, stderr } = verify([...args]);
  expect(exitCode).toBe(0);
  expect(stderr.toString()).toBe('');
  const output = stdout.toString();
  for (const sensitive of [fakeIng.pin, fakeIng.iban, fakeIng.userId, privateCanary]) expect(output.includes(sensitive)).toBe(false);
  expect(output.trimEnd().split('\n')).toEqual([
    'Synthetic FinTS verification (no bank connection)',
    'Booking date | Value date | Signed minor units | Currency',
    '2026-01-06 | 2026-01-07 | -1234 | EUR',
    '2026-01-06 | 2026-01-07 | -1234 | EUR',
    '2026-01-29 | 2026-01-30 | 1 | EUR',
    'Booked balance: 8000 minor units (EUR)',
    'PASS  Both initial purchases retained',
    'PASS  delivery: deliveryFailed (deliveryFailed), checkpoint unchanged',
    'PASS  Overlapping read adds one booking',
    'PASS  Replaying the same period adds none',
    'PASS  Delivered bookings stored once by ID',
    'PASS  Confirmed empty period',
    'PASS  challenge: actionRequired (approvalRequired), checkpoint unchanged',
    'PASS  interrupted: incomplete (transportFailed), checkpoint unchanged',
    'PASS  malformed: incomplete (unexpectedError), checkpoint unchanged',
    'PASS  rejected login: authHalted (initializationRefused), blocks the next read',
  ]);
});

test.each([
  ['live-init', ['--mode=live-init']],
  ['live-repeat', ['--mode=live-repeat']],
  ['positional', ['synthetic-private-argument']],
  ['empty', ['']],
  ['space-separated mode', ['--mode', 'synthetic']],
  ['extra argument', ['--mode=synthetic', 'synthetic-private-argument']],
  ['duplicate mode', ['--mode=synthetic', '--mode=synthetic']],
] as const)('refuses unsupported arguments before reading state: %s', (_name, args) => {
  const { exitCode, stdout, stderr } = verify([...args]);
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe('Usage: bun run verify:fints [--mode=synthetic]. Live access is not enabled.\n');
});

test('fresh processes resume the fixture session with stdin closed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-repeat-'));
  try {
    for (const [scenario, expectedAdded] of [
      ['initial', 2],
      ['repeat', 1],
      ['repeat', 0],
    ] as const) {
      const script = `
        import { LocalStateStore } from './src/banking/state-store';
        import { syncAccount } from './src/banking/sync';
        import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from './src/banking/fints/fake-ing-bank';
        import { createIngReader } from './src/banking/fints/ing-reader';
        const reader = createIngReader(fakeIng, fakeIngBank('${scenario}').exchange, fakeNow);
        const result = await syncAccount(new LocalStateStore(${JSON.stringify(directory)}), fakeWindow, reader, () => {});
        if (result.kind !== 'complete') process.exit(1);
        console.log(result.added);
      `;
      const child = Bun.spawnSync([process.execPath, '--no-env-file', '--eval', script], {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        env: {},
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(child.exitCode).toBe(0);
      expect(child.stderr.toString()).toBe('');
      expect(child.stdout.toString().trim()).toBe(String(expectedAdded));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
