import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { importBookings } from '../../src/live-check/bookings-import';
import { MemoryAccountStore } from '../fixtures/memory-account-store';

const script = fileURLToPath(new URL('../../scripts/synthetic-bookings-file.ts', import.meta.url));
const account = { accountKey: 'ci-synthetic-account', bankCode: '50010517', iban: 'DE57500105170000000042', currency: 'EUR' };

function generate(env: Record<string, string>) {
  const base = { PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp' };
  const result = Bun.spawnSync([process.execPath, 'run', '--no-env-file', script], { env: { ...base, ...env }, stdin: 'ignore' });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

test('prints a bookings file for the configured account that imports two bookings through 2026-01-20', async () => {
  const { code, out, err } = generate({ FINANCE_TRACKER_ACCOUNT_KEY: account.accountKey });
  expect({ code, err }).toEqual({ code: 0, err: '' });
  const store = new MemoryAccountStore(account);
  expect(await importBookings(store, out)).toEqual({ kind: 'imported', added: 2, kept: 0, through: '2026-01-20' });
  expect(await importBookings(store, out)).toEqual({ kind: 'imported', added: 0, kept: 2, through: '2026-01-20' });
});

test('refuses to print a file without an account key', () => {
  const { code, out, err } = generate({});
  expect(code).toBe(2);
  expect(out).toBe('');
  expect(err).toBe('Set FINANCE_TRACKER_ACCOUNT_KEY first.\n');
});
