import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syntheticBookingsFile } from '../../scripts/synthetic-bookings-file';
import { accountDay, daysBefore } from '../../src/banking/fints/checks';
import { fakeExtraAccounts, fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { setupMessages } from '../../src/live-check/settings';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { expectNoCanaries } from '../fixtures/canaries';
import { newConfigFile } from '../fixtures/config-store';
import { databaseEnv } from '../fixtures/database-env';
import { withClient } from '../fixtures/postgres-store';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

const command = fileURLToPath(new URL('../../scripts/live-check.ts', import.meta.url));
const backend = fileURLToPath(new URL('../../', import.meta.url));

const productConfig = await newConfigFile({ productId: fakeIng.productId });
const storeEnv = {
  FINANCE_TRACKER_ACCOUNT_KEY: fakeIng.accountKey,
  FINANCE_TRACKER_IBAN: fakeIng.iban,
  FINANCE_TRACKER_CONFIG_FILE: productConfig.path,
  ...databaseEnv(unusedDatabase),
  FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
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

test('names a missing DATABASE_PASSWORD before anything else happens', () => {
  const env: Record<string, string> = { ...storeEnv };
  delete env.DATABASE_PASSWORD;
  const { exitCode, stdout, stderr } = liveCheck(readYesterday(), tmpdir(), env);
  expect(exitCode).toBe(2);
  expect(stdout.toString()).toBe('');
  expect(stderr.toString()).toBe(`${setupMessages.databasePasswordMissing}\n`);
});

test.each([
  ['FINANCE_TRACKER_ACCOUNT_KEY', setupMessages.accountKeyMissing],
  ['FINANCE_TRACKER_IBAN', setupMessages.ibanMissing],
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

describe('the product ID from config.yaml', () => {
  const bankCommands = [readYesterday(), ['accounts'], ['depot']];
  const bankEnv = { ...storeEnv, FINANCE_TRACKER_DEPOTS: 'my-depot=0000000045', FINANCE_TRACKER_PRODUCT_ID: fakeIng.productId };
  const productIdMissing = 'Set the FinTS product ID first: start the app once, then set productId through PUT /api/admin/settings.\n';

  function refusesEveryBankCommand(env: Record<string, string>, message: string) {
    for (const args of bankCommands) {
      const { exitCode, stdout, stderr } = liveCheck(args, tmpdir(), env);
      expect(exitCode).toBe(2);
      expect(stdout.toString()).toBe('');
      expect(stderr.toString()).toBe(message);
    }
  }

  test('a missing config file names the admin settings and creates no file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'finance-config-cli-'));
    try {
      const path = join(directory, 'config.yaml');
      refusesEveryBankCommand({ ...bankEnv, FINANCE_TRACKER_CONFIG_FILE: path }, productIdMissing);
      expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('a null product ID names the admin settings', async () => {
    const { path } = await newConfigFile({ productId: null });
    refusesEveryBankCommand({ ...bankEnv, FINANCE_TRACKER_CONFIG_FILE: path }, productIdMissing);
  });

  test('a config file that cannot be loaded gives its fixed message', () => {
    const directory = mkdtempSync(join(tmpdir(), 'finance-config-cli-'));
    try {
      refusesEveryBankCommand(
        { ...bankEnv, FINANCE_TRACKER_CONFIG_FILE: directory },
        'Could not read config.yaml. It must be a regular UTF-8 file of at most 64 KiB that the app can read.\n',
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

test('refuses an invalid session key before any prompt without echoing it', () => {
  const canary = 'SHORT_KEY_CANARY';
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
    const env = { ...storeEnv, ...databaseEnv({ ...unusedDatabase, host: directory }) };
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

describe.skipIf(!databaseAvailable)('owner', () => {
  async function withImport(run: (database: DatabaseSettings, file: string, adminId: string) => Promise<void>): Promise<void> {
    const directory = mkdtempSync(join(tmpdir(), 'finance-owner-cli-'));
    try {
      const file = join(directory, 'bookings.json');
      writeFileSync(file, syntheticBookingsFile(fakeIng.accountKey), { mode: 0o600 });
      await withTestDatabase(async (database) => {
        const [admin]: { id: string }[] = await withClient(
          database,
          (sql) => sql`insert into users (username, display_name, is_admin, created_at, updated_at)
            values ('admin', 'Admin', true, now(), now()) returning id`,
        );
        if (!admin) throw new Error('no admin');
        await run(database, file, admin.id);
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  test('import with users present and no holder prints the loginUnowned message and exits 2', async () => {
    await withImport(async (database, file) => {
      const { exitCode, stdout, stderr } = liveCheck(['import', `--file=${file}`], tmpdir(), { ...storeEnv, ...databaseEnv(database) });
      expect(exitCode).toBe(2);
      expect(stdout.toString()).toBe('');
      expect(stderr.toString()).toBe(`${setupMessages.loginUnowned}\n`);
      const counts = await withClient(
        database,
        (sql) => sql`select (select count(*)::int from bank_logins) as logins, (select count(*)::int from accounts) as accounts,
          (select count(*)::int from bookings) as bookings`,
      );
      expect(counts).toEqual([{ logins: 0, accounts: 0, bookings: 0 }]);
    });
  });

  test('import with an unknown owner prints the ownerUnknown message and exits 2', async () => {
    await withImport(async (database, file) => {
      const args = ['import', '--owner=nobody', `--file=${file}`];
      const { exitCode, stdout, stderr } = liveCheck(args, tmpdir(), { ...storeEnv, ...databaseEnv(database) });
      expect(exitCode).toBe(2);
      expect(stdout.toString()).toBe('');
      expect(stderr.toString()).toBe(`${setupMessages.ownerUnknown}\n`);
      expect(stderr.toString()).not.toContain('nobody');
    });
  });

  test('import --owner=<admin> saves and the admin owns the account', async () => {
    await withImport(async (database, file, adminId) => {
      const args = ['import', `--file=${file}`, '--owner=Admin'];
      const readOnly = { PGOPTIONS: '-c default_transaction_read_only=on' };
      const { exitCode, stderr } = liveCheck(args, tmpdir(), { ...storeEnv, ...databaseEnv(database), ...readOnly });
      expect(stderr.toString()).toBe('');
      expect(exitCode).toBe(0);
      await withClient(database, async (sql) => {
        expect(await sql`select user_id from bank_logins`).toEqual([{ user_id: adminId }]);
        expect(await sql`select a.account_key, x.user_id, x.role from account_access x join accounts a on a.id = x.account_id`).toEqual([
          { account_key: fakeIng.accountKey, user_id: adminId, role: 'owner' },
        ]);
        expect(await sql`select count(*)::int as bookings from bookings`).toEqual([{ bookings: 2 }]);
      });
    });
  });
});
