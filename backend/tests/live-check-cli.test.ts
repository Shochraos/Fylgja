import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountDay, daysBefore } from '../src/banking/fints/checks';
import { fakeExtraAccounts, fakeIng } from '../src/banking/fints/fake-ing-bank';
import { setupMessages } from '../src/live-check/settings';
import { expectNoCanaries } from './fixtures/canaries';

const command = fileURLToPath(new URL('../scripts/live-check.ts', import.meta.url));
const backend = fileURLToPath(new URL('../', import.meta.url));

const storeEnv = {
  FINANCE_TRACKER_ACCOUNT_KEY: fakeIng.accountKey,
  FINANCE_TRACKER_IBAN: fakeIng.iban,
  FINANCE_TRACKER_PRODUCT_ID: fakeIng.productId,
  DATABASE_URL: 'postgres://postgres@localhost/unused',
  FINANCE_TRACKER_SESSION_KEY: Buffer.alloc(32, 7).toString('base64'),
};

function liveCheck(args: string[], home: string, env: Record<string, string> = storeEnv) {
  return Bun.spawnSync([process.execPath, '--no-env-file', command, ...args], {
    env: { TMPDIR: tmpdir(), HOME: home, ...env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

test('refuses unsupported arguments', () => {
  const { exitCode, stdout, stderr } = liveCheck(['--mode=live'], tmpdir());
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe(`${setupMessages.usage}\n`);
  expectNoCanaries(stdout.toString(), stderr.toString());
});

test('the package command refuses unsupported arguments without echoing them', () => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(
    [process.execPath, 'run', '--no-env-file', 'live-check', '--mode=SYNTHETIC_ARGV_CANARY'],
    {
      cwd: backend,
      env: { TMPDIR: tmpdir(), HOME: tmpdir() },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe(`${setupMessages.usage}\n`);
  expect(stdout.toString().includes('SYNTHETIC_ARGV_CANARY')).toBe(false);
  expect(stderr.toString().includes('SYNTHETIC_ARGV_CANARY')).toBe(false);
});

function readYesterday(): string[] {
  const yesterday = daysBefore(accountDay(new Date()), 1);
  return ['read', `--from=${yesterday}`, `--to=${yesterday}`];
}

test('refuses to prompt without a terminal', () => {
  const { exitCode, stdout, stderr } = liveCheck(readYesterday(), tmpdir());
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe('live-check read needs an interactive terminal. It never reads a login from pipes, files or CI.\n');
  expectNoCanaries(stdout.toString(), stderr.toString());
});

test('accounts refuses to prompt without a terminal, even without configured accounts', () => {
  const { FINANCE_TRACKER_ACCOUNT_KEY: _key, FINANCE_TRACKER_IBAN: _iban, ...env } = storeEnv;
  const { exitCode, stdout, stderr } = liveCheck(['accounts'], tmpdir(), env);
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe('live-check accounts needs an interactive terminal. It never reads a login from pipes, files or CI.\n');
  expectNoCanaries(stdout.toString(), stderr.toString());
});

test('depot refuses to prompt without a terminal, even without configured accounts', () => {
  const { FINANCE_TRACKER_ACCOUNT_KEY: _key, FINANCE_TRACKER_IBAN: _iban, ...env } = storeEnv;
  const { exitCode, stdout, stderr } = liveCheck(['depot'], tmpdir(), { ...env, FINANCE_TRACKER_DEPOTS: 'my-depot=0000000045' });
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe('live-check depot needs an interactive terminal. It never reads a login from pipes, files or CI.\n');
  expect(stderr.toString()).not.toContain('0000000045');
  expectNoCanaries(stdout.toString(), stderr.toString());
});

test('depot names a missing depot list', () => {
  const { exitCode, stdout, stderr } = liveCheck(['depot'], tmpdir());
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe(`${setupMessages.depotsMissing}\n`);
  expectNoCanaries(stdout.toString(), stderr.toString());
});

test('refuses an invalid account list without echoing it', () => {
  const { FINANCE_TRACKER_ACCOUNT_KEY: _key, FINANCE_TRACKER_IBAN: _iban, ...env } = storeEnv;
  const list = `SYNTHETIC_NAME_CANARY=${fakeIng.iban},SYNTHETIC_NAME_CANARY=${fakeExtraAccounts.listed.iban}`;
  for (const args of [readYesterday(), ['accounts'], ['reset-auth'], ['recover'], ['import', '--file=/nonexistent']]) {
    const { exitCode, stdout, stderr } = liveCheck(args, tmpdir(), { ...env, FINANCE_TRACKER_ACCOUNTS: list });
    expect(exitCode).toBe(2);
    expect(stdout.toString()).toBe('');
    expect(stderr.toString()).toBe(`${setupMessages.accountsInvalid}\n`);
    expect(stderr.toString()).not.toContain('SYNTHETIC_NAME_CANARY');
    expectNoCanaries(stdout.toString(), stderr.toString());
  }
});

test('names a missing DATABASE_URL before anything else happens', () => {
  const { DATABASE_URL: _url, ...env } = storeEnv;
  const { exitCode, stdout, stderr } = liveCheck(readYesterday(), tmpdir(), env);
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe(`${setupMessages.databaseUrlMissing}\n`);
});

test.each([
  ['FINANCE_TRACKER_ACCOUNT_KEY', setupMessages.accountKeyMissing],
  ['FINANCE_TRACKER_IBAN', setupMessages.ibanMissing],
  ['FINANCE_TRACKER_PRODUCT_ID', setupMessages.productIdMissing],
] as const)('names a missing %s', (variable, message) => {
  const env: Record<string, string> = { ...storeEnv };
  delete env[variable];
  for (const args of [readYesterday(), ['reset-auth'], ['recover'], ['import', '--file=/nonexistent']]) {
    const { exitCode, stdout, stderr } = liveCheck(args, tmpdir(), env);
    expect(exitCode).toBe(2);
    expect(stdout.toString()).toBe('');
    expect(stderr.toString()).toBe(`${message}\n`);
  }
});

test('refuses an invalid session key before any prompt without echoing it', () => {
  const canary = 'SYNTHETIC_KEY_CANARY';
  const { exitCode, stdout, stderr } = liveCheck(readYesterday(), tmpdir(), { ...storeEnv, FINANCE_TRACKER_SESSION_KEY: canary });
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe(`${setupMessages.sessionKeyInvalid}\n`);
  expect(stderr.toString()).not.toContain(canary);
});

test('refuses an invalid import file before opening the database', () => {
  const directory = mkdtempSync(join(tmpdir(), 'finance-import-cli-'));
  try {
    const path = join(directory, 'bookings.json');
    writeFileSync(path, '{"version":1}', { mode: 0o600 });
    const env = { ...storeEnv, DATABASE_URL: `postgres://postgres@localhost/unused?host=${encodeURIComponent(directory)}` };
    const { exitCode, stdout, stderr } = liveCheck(['import', `--file=${path}`], tmpdir(), env);
    expect(exitCode).toBe(1);
    expect(stdout.toString()).toBe(
      'refused (importInvalid)\nThe file is invalid or has bookings after the saved checkpoint. Nothing was imported.\n',
    );
    expect(stderr.toString()).toBe('');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
