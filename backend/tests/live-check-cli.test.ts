import { expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountDay, daysBefore } from '../src/banking/fints/checks';
import { fakeIng } from '../src/banking/fints/fake-ing-bank';
import { setupMessages } from '../src/live-check/settings';
import { expectNoCanaries } from './fixtures/canaries';

const command = fileURLToPath(new URL('../scripts/live-check.ts', import.meta.url));
const backend = fileURLToPath(new URL('../', import.meta.url));

const storeEnv = {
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

async function withConfiguredHome(run: (home: string, dir: string) => void): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'finance-live-cli-'));
  try {
    await chmod(home, 0o700);
    const dir = join(home, 'data');
    await mkdir(dir, { mode: 0o700 });
    await chmod(dir, 0o700);
    await writeFile(
      join(dir, 'config.json'),
      JSON.stringify({ accountKey: fakeIng.accountKey, iban: fakeIng.iban, productId: fakeIng.productId }),
      {
        mode: 0o600,
      },
    );
    run(home, dir);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function readYesterday(dir: string): string[] {
  const yesterday = daysBefore(accountDay(new Date()), 1);
  return ['read', `--from=${yesterday}`, `--to=${yesterday}`, `--dir=${dir}`];
}

test('refuses to prompt without a terminal', async () => {
  await withConfiguredHome((home, dir) => {
    const { exitCode, stdout, stderr } = liveCheck(readYesterday(dir), home);
    expect(exitCode).toBe(2);
    expect(stdout.toString()).toBe('');
    expect(stderr.toString()).toBe('live-check read needs an interactive terminal. It never reads a login from pipes, files or CI.\n');
    expectNoCanaries(stdout.toString(), stderr.toString());
  });
});

test('names a missing DATABASE_URL before anything else happens', async () => {
  await withConfiguredHome((home, dir) => {
    const { exitCode, stdout, stderr } = liveCheck(readYesterday(dir), home, {
      FINANCE_TRACKER_SESSION_KEY: storeEnv.FINANCE_TRACKER_SESSION_KEY,
    });
    expect(exitCode).toBe(2);
    expect(stdout.toString()).toBe('');
    expect(stderr.toString()).toBe(`${setupMessages.databaseUrlMissing}\n`);
  });
});
