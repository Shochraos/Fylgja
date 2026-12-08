import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import { fakeDepot, fakeIng, fakeIngBank, fakeNow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { defaultAppConfig } from '../../src/config/app-config';
import { serializeConfigDocument } from '../../src/config/config-document';
import { type LiveCheckIo, runLiveCheck } from '../../src/live-check/command';
import { setupMessages } from '../../src/live-check/settings';
import { sqlOptions } from '../../src/storage/sql-options';
import { expectNoCanaries } from '../fixtures/canaries';
import { databaseEnv } from '../fixtures/database-env';
import { FakeTerminal } from '../fixtures/fake-terminal';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { createTestDatabase, databaseAvailable, type ScratchDatabase } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

const savedLine = 'Saved to the database.';
const unfinishedDepot = 'The depot read did not finish. Note the reason above.';
const depotSaveFailed = 'Saving that depot failed. Nothing was saved for it.';
const depotKeyMismatch =
  'The saved depot does not match FINANCE_TRACKER_DEPOTS. Keep each depot name with the depot number it was first saved with.';
const completeLine = `${fakeDepot.depotKey}: complete: 2 holdings on 2026-01-31.`;
const frameLine = 'mt535 line=39 of=38 expected=end kind=none previous=:16S: endings=crlf';
const missingDepot = { depotKey: 'missing-depot-fixture', depotNumber: '99' };
const depotSecrets = [
  privateCanary,
  fakeDepot.depotNumber,
  missingDepot.depotNumber.padStart(10, '0'),
  'DE0005190003',
  'DE0001102580',
  '519000',
  '110258',
  'BAYERISCHE',
  'BUNDESREP',
  '447500',
  '985000',
  '1432500',
  '4475',
  '9850',
  '14325',
  '89,5',
  '89.5',
  '98,5',
  '98.5',
  '81,25',
  '81.25',
];
const baseEnv = {
  FINANCE_TRACKER_DEPOTS: `${fakeDepot.depotKey}=${fakeDepot.depotNumber}`,
};
const rejectStatements = `create function test_reject_depot() returns trigger language plpgsql as $$
  begin raise exception 'synthetic storage failure'; end $$;
  create trigger test_reject_depot before insert on depot_statements for each row execute function test_reject_depot();`;

let scratch: string;
let testDatabase: ScratchDatabase | undefined;

interface Overrides {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly terminal?: FakeTerminal;
}

function expectNoDepotSecrets(text: string): void {
  for (const secret of depotSecrets) expect(text.includes(secret)).toBe(false);
}

type Scenario = Parameters<typeof fakeIngBank>[0];

async function run(scenario: Scenario, overrides: Overrides = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const counts = { factory: 0 };
  const terminal = overrides.terminal ?? new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin}\r`]);
  const io: LiveCheckIo = {
    args: overrides.args ?? ['depot'],
    env: {
      ...baseEnv,
      FINANCE_TRACKER_CONFIG_FILE: join(scratch, 'config.yaml'),
      ...databaseEnv(testDatabase?.database ?? unusedDatabase),
      FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
      ...overrides.env,
    },
    cwd: scratch,
    terminal,
    stdoutIsTty: true,
    out: (line) => out.push(line),
    err: (text) => err.push(text),
    exchange: () => {
      counts.factory += 1;
      return fakeIngBank(scenario).exchange;
    },
    clock: fakeNow,
    sleep: async () => {},
  };
  const code = await runLiveCheck(io);
  expectNoCanaries(out.join('\n'), err.join(''));
  expectNoDepotSecrets(`${out.join('\n')}${err.join('')}`);
  return { code, out, err, counts, terminal };
}

async function withSql<R>(use: (sql: SQL) => Promise<R>): Promise<R> {
  if (!testDatabase) throw new Error('no test database');
  const sql = new SQL(sqlOptions(testDatabase.database));
  try {
    return await use(sql);
  } finally {
    await sql.close();
  }
}

async function stored(): Promise<{ statements: number; holdings: number }> {
  const [row]: { statements: number; holdings: number }[] = await withSql(
    (sql) => sql`select (select count(*)::int from depot_statements) as statements, (select count(*)::int from depot_holdings) as holdings`,
  );
  return row ?? { statements: -1, holdings: -1 };
}

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'finance-depot-'));
  await chmod(scratch, 0o700);
  await writeFile(join(scratch, 'config.yaml'), serializeConfigDocument({ ...defaultAppConfig, productId: fakeIng.productId }));
  testDatabase = databaseAvailable ? await createTestDatabase() : undefined;
});

afterEach(async () => {
  await testDatabase?.drop();
  testDatabase = undefined;
  await rm(scratch, { recursive: true, force: true });
});

describe.skipIf(!databaseAvailable)('depot', () => {
  test('reads, saves and reports the holding count and statement date only', async () => {
    const result = await run('depot');
    expect(result.code).toBe(0);
    expect(result.out).toEqual([completeLine, savedLine]);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n']);
    expect(result.counts.factory).toBe(1);
    expect(await stored()).toEqual({ statements: 1, holdings: 2 });
    expect(result.terminal.listenerCount).toBe(0);
  });

  test('runs next to configured accounts', async () => {
    const result = await run('depot', { env: { FINANCE_TRACKER_ACCOUNT_KEY: fakeIng.accountKey, FINANCE_TRACKER_IBAN: fakeIng.iban } });
    expect(result.code).toBe(0);
    expect(result.out).toEqual([completeLine, savedLine]);
  });

  test('continues after a depot-scoped failure, saves the complete depot and exits 1', async () => {
    const env = { FINANCE_TRACKER_DEPOTS: `${missingDepot.depotKey}=${missingDepot.depotNumber},${baseEnv.FINANCE_TRACKER_DEPOTS}` };
    const result = await run('depot', { env });
    expect(result.code).toBe(1);
    expect(result.out).toEqual([`${missingDepot.depotKey}: failed (accountNotFound)`, unfinishedDepot, completeLine, savedLine]);
    expect(await stored()).toEqual({ statements: 1, holdings: 2 });
  });

  test('reports an incomplete depot answer without saving anything', async () => {
    const result = await run('depot-total');
    expect(result.code).toBe(1);
    expect(result.out).toEqual([`${fakeDepot.depotKey}: incomplete (depotIncomplete)`, unfinishedDepot]);
    expect(await stored()).toEqual({ statements: 0, holdings: 0 });
  });

  test('stops at an approval request and marks the remaining depots not read', async () => {
    const env = { FINANCE_TRACKER_DEPOTS: `${baseEnv.FINANCE_TRACKER_DEPOTS},${missingDepot.depotKey}=${missingDepot.depotNumber}` };
    const result = await run('depot-tan', { env });
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      `${fakeDepot.depotKey}: actionRequired (approvalRequired)`,
      'ING asked for approval. Nothing was submitted. Stop here.',
      `${missingDepot.depotKey}: not read`,
    ]);
  });

  test('reports a save the database refuses with a depot hint', async () => {
    await withSql((sql) => sql.unsafe(rejectStatements));
    const result = await run('depot');
    expect(result.code).toBe(1);
    expect(result.out).toEqual([`${fakeDepot.depotKey}: deliveryFailed (deliveryFailed)`, depotSaveFailed]);
    expect(await stored()).toEqual({ statements: 0, holdings: 0 });
  });

  test('a depot name saved with another depot number names FINANCE_TRACKER_DEPOTS and saves nothing', async () => {
    expect((await run('depot')).code).toBe(0);
    await withSql((sql) => sql`update depots set depot_number = '46'`);
    const result = await run('depot');
    expect(result.code).toBe(1);
    expect(result.out).toEqual([`${fakeDepot.depotKey}: deliveryFailed (accountKeyMismatch)`, depotSaveFailed, depotKeyMismatch]);
    expect(await stored()).toEqual({ statements: 1, holdings: 2 });
  });

  test('a refused login halts the depot command like read', async () => {
    const first = await run('init-rejected');
    expect(first.code).toBe(1);
    expect(first.out).toEqual([
      `${fakeDepot.depotKey}: authHalted (initializationRefused)`,
      'Login halted. Check your login in online banking, then run reset-auth.',
    ]);
    const halted = await run('depot');
    expect(halted.out).toEqual(['authHalted', 'Login halted. Check your login in online banking, then run reset-auth.']);
  });

  test('--diagnose names the MT535 frame position of a rejected answer once, without a stage line', async () => {
    const result = await run('depot-frame', { args: ['depot', '--diagnose'] });
    expect(result.code).toBe(1);
    expect(result.out.slice(0, 2)).toEqual([`${fakeDepot.depotKey}: incomplete (depotInvalid)`, unfinishedDepot]);
    expect(result.out.filter((line) => line.startsWith('mt535 '))).toEqual([frameLine]);
    expect(result.out.at(-1)).toBe(frameLine);
    expect(result.out.some((line) => line.startsWith('failed stage:'))).toBe(false);
    expect(result.out.filter((line) => line.startsWith('#')).length).toBeGreaterThan(0);
  });

  test('--diagnose prints no MT535 line after a complete read', async () => {
    const result = await run('depot', { args: ['depot', '--diagnose'] });
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual([completeLine, savedLine]);
    expect(result.out.some((line) => line.startsWith('mt535 '))).toBe(false);
    expect(result.out.filter((line) => line.startsWith('#')).length).toBeGreaterThan(0);
  });

  test('Ctrl-C at the PIN', async () => {
    const terminal = new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin.slice(0, 4)}\x03`]);
    const result = await run('depot', { terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n', 'Cancelled. Nothing was sent to ING.\n']);
    expect(result.out).toEqual([]);
    expect(result.counts.factory).toBe(0);
  });

  test('without --diagnose prints no trace for a rejected answer', async () => {
    const result = await run('depot-frame');
    expect(result.out).toEqual([`${fakeDepot.depotKey}: incomplete (depotInvalid)`, unfinishedDepot]);
  });
});

describe('depot refusals', () => {
  async function refused(overrides: Overrides, message: string) {
    const terminal = overrides.terminal ?? new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin}\r`]);
    const result = await run('depot', { ...overrides, terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual([`${message}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts.factory).toBe(0);
    expect(terminal.rawModes).toEqual([]);
  }

  test('not a TTY', async () => {
    await refused(
      { terminal: new FakeTerminal([], false) },
      'live-check depot needs an interactive terminal. It never reads a login from pipes, files or CI.',
    );
  });

  test('CI is set', async () => {
    await refused(
      { env: { CI: 'true' } },
      'live-check depot needs an interactive terminal. It never reads a login from pipes, files or CI.',
    );
  });

  test('missing depot list', async () => {
    await refused({ env: { FINANCE_TRACKER_DEPOTS: undefined } }, setupMessages.depotsMissing);
    await refused({ env: { FINANCE_TRACKER_DEPOTS: '' } }, setupMessages.depotsMissing);
  });

  test('an invalid depot list refuses every command without echoing it', async () => {
    const env = { FINANCE_TRACKER_DEPOTS: `${fakeDepot.depotKey}=${fakeDepot.depotNumber},${fakeDepot.depotKey}=46` };
    const withAccount = { ...env, FINANCE_TRACKER_ACCOUNT_KEY: fakeIng.accountKey, FINANCE_TRACKER_IBAN: fakeIng.iban };
    for (const args of [['depot'], ['accounts'], ['reset-auth'], ['recover'], ['read', '--from=2026-01-01', '--to=2026-01-31']]) {
      await refused({ args, env: withAccount }, setupMessages.depotsInvalid);
    }
  });

  test('a depot name that an account uses', async () => {
    const env = {
      FINANCE_TRACKER_ACCOUNT_KEY: fakeIng.accountKey,
      FINANCE_TRACKER_IBAN: fakeIng.iban,
      FINANCE_TRACKER_DEPOTS: `${fakeIng.accountKey}=${fakeDepot.depotNumber}`,
    };
    await refused({ env }, setupMessages.depotsInvalid);
  });

  test('usage error', async () => {
    await refused({ args: ['depot', '--diagnose', '--diagnose'] }, setupMessages.usage);
    await refused({ args: ['depot', 'extra'] }, setupMessages.usage);
  });
});
