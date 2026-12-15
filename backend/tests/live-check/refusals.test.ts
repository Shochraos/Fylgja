import { describe, expect, test } from 'bun:test';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { accountDay, daysBefore } from '../../src/banking/fints/checks';
import { fakeDepot, fakeExtraAccounts, fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { defaultAppConfig } from '../../src/config/app-config';
import { serializeConfigDocument } from '../../src/config/config-document';
import { configProblemMessage } from '../../src/config/config-messages';
import { setupMessages } from '../../src/live-check/settings';
import { newConfigFile } from '../fixtures/config-store';
import { databaseEnv } from '../fixtures/database-env';
import { FakeTerminal } from '../fixtures/fake-terminal';
import { depotEnv, type Env, importFileText, type LiveRun, noAccountsEnv, readArgs, useLiveCheck } from '../fixtures/live-check-run';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { databaseAvailable } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

const notInteractive = (command: string) =>
  `live-check ${command} needs an interactive terminal. It never reads a login from pipes, files or CI.`;
const noPassword: Env = { DATABASE_PASSWORD: undefined };
const giro = { accountKey: fakeIng.accountKey, iban: fakeIng.iban };
const extraA = fakeExtraAccounts.listed;
const extraB = fakeExtraAccounts.discovered;
const entry = ({ accountKey, iban }: { accountKey: string; iban: string }) => `${accountKey}=${iban}`;
const depot = { depotKey: fakeDepot.depotKey, depotNumber: fakeDepot.depotNumber };
const otherDepot = { depotKey: 'ing-depot-other', depotNumber: '46' };
const depotEntry = ({ depotKey, depotNumber }: { depotKey: string; depotNumber: string }) => `${depotKey}=${depotNumber}`;
const extraIban = (index: number) => {
  const national = `50010517${String(index).padStart(10, '0')}`;
  const check = 98n - (BigInt(`${national}131400`) % 97n);
  return `DE${String(check).padStart(2, '0')}${national}`;
};
const list = (accounts: string): Env => ({ ...noAccountsEnv, FINANCE_TRACKER_ACCOUNTS: accounts });
const depots = (value: string | undefined): Env => ({ FINANCE_TRACKER_DEPOTS: value });

function expectRefused(result: LiveRun, message: string, env: Env = {}): void {
  expect({ code: result.code, err: result.err, out: result.out, counts: result.counts, rawModes: result.terminal.rawModes }).toEqual({
    code: 2,
    err: [`${message}\n`],
    out: [],
    counts: { factory: 0, wire: 0 },
    rawModes: [],
  });
  for (const value of Object.values(env)) {
    if (value !== undefined && value.length > 3 && !message.includes(value)) expect(result.err.join('')).not.toContain(value);
  }
}

describe('command line', () => {
  const live = useLiveCheck('none');

  test.each([
    [[]],
    [['--mode=SYNTHETIC_ARGV_CANARY']],
    [['fetch']],
    [['read']],
    [['read', '--from=2026-01-01']],
    [['read', '--to=2026-01-31']],
    [['read', '--from', '2026-01-01', '--to=2026-01-31']],
    [['read', '--from=2026-01-01', '--from=2026-01-02', '--to=2026-01-31']],
    [['read', '--from=', '--to=2026-01-31']],
    [[...readArgs, '--dir=/tmp/data']],
    [[...readArgs, '--mode=live']],
    [[...readArgs, 'extra']],
    [[...readArgs, '--diagnose=1']],
    [[...readArgs, '--diagnose', '--diagnose']],
    [['read', '--diagnose']],
    [['accounts', '--diagnose']],
    [['accounts', 'extra']],
    [['accounts', '--from=2026-01-01']],
    [['depot', '--diagnose', '--diagnose']],
    [['depot', '--diagnose=1']],
    [['depot', 'extra']],
    [['depot', '--from=2026-01-01']],
    [['depot', '--discard-session']],
    [['reset-auth', '--from=2026-01-01']],
    [['reset-auth', '--dir=/tmp/data']],
    [['reset-auth', 'extra']],
    [['reset-auth', '--other']],
    [['reset-auth', '--diagnose']],
    [['reset-auth', '--discard-session', '--discard-session']],
    [['reset-auth', '--discard-session=1']],
    [['recover', '--to=2026-01-31']],
    [['recover', '--dir=/tmp/data']],
    [['recover', '--diagnose']],
    [['recover', '--discard-session']],
    [['import']],
    [['import', '--file=']],
    [['import', '--file']],
    [['import', '--file=/a', '--file=/b']],
    [['import', '--file=/a', '--dir=/d']],
    [['import', '--file=/f', '--diagnose']],
    [['import', '--file=/f', '--owner=']],
    [['import', '--file=/f', '--owner']],
    [['import', '--file=/f', '--owner=ab']],
    [['import', '--file=/f', `--owner=${'a'.repeat(65)}`]],
    [['import', '--file=/f', '--owner=a b c']],
    [['import', '--file=/f', '--owner=adm!n']],
    [['import', '--file=/f', '--owner=admin', '--owner=admin']],
    [['recover', '--owner=']],
  ] as const)('refuses the arguments %p with the usage text', async (args) => {
    const result = await live.run('initial', { args });
    expectRefused(result, setupMessages.usage);
    expect(result.err[0]).toBe(
      'Usage: read --from=YYYY-MM-DD --to=YYYY-MM-DD [--diagnose] | accounts | depot [--diagnose] | reset-auth [--discard-session] | recover | import --file=PATH [--owner=USERNAME]\n',
    );
    expect(result.err.join('')).not.toContain('SYNTHETIC_ARGV_CANARY');
  });

  test.each([
    [readArgs, undefined],
    [['read', '--to=2026-01-31', '--from=2026-01-01'], undefined],
    [['read', '--diagnose', '--from=2026-01-01', '--to=2026-01-31'], undefined],
    [['read', '--owner=a.b_c-1', '--from=2026-01-01', '--diagnose', '--to=2026-01-31'], undefined],
    [['read', '--from=2026-01-31', '--to=2026-01-31'], undefined],
    [['read', '--from=2025-11-05', '--to=2026-01-31'], undefined],
    [['read', '--from=2026-01-01', '--to=2026-02-01'], new Date('2026-02-01T23:30:00Z')],
    [['accounts'], undefined],
    [['accounts', '--owner=admin'], undefined],
    [['depot'], undefined],
    [['depot', '--diagnose', '--owner=admin'], undefined],
    [['reset-auth'], undefined],
    [['reset-auth', '--owner=admin', '--discard-session'], undefined],
    [['recover', '--owner=abc'], undefined],
    [['recover', `--owner=${'a'.repeat(64)}`], undefined],
    [['import', '--owner=Admin', '--file=rel/bookings.json'], undefined],
    [['import', '--file=/f', '--owner= Admin '], undefined],
  ] as const)('accepts %p and goes on to the database settings', async (args, now) => {
    const unchecked = await live.run('initial', { args, env: { ...depotEnv, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, ...(now ? { now } : {}) });
    expectRefused(unchecked, setupMessages.tlsVerificationDisabled);
    const result = await live.run('initial', { args, env: { ...depotEnv, ...noPassword }, ...(now ? { now } : {}) });
    expectRefused(result, setupMessages.databasePasswordMissing);
  });

  test.each([
    ['2026-01-01', '2026-02-01'],
    ['2026-01-01', '2026-02-02'],
    ['2026-01-31', '2026-01-01'],
    ['2025-11-04', '2026-01-31'],
    ['2026-02-30', '2026-02-30'],
    ['2026-01-01', '2026-1-31'],
  ] as const)('refuses the read window %s to %s before the settings', async (from, to) => {
    const result = await live.run('initial', { args: ['read', `--from=${from}`, `--to=${to}`], env: { ...noAccountsEnv, ...noPassword } });
    expectRefused(result, setupMessages.windowInvalid);
  });
});

describe('settings', () => {
  const live = useLiveCheck('none');
  const all = [readArgs, ['accounts'], ['depot'], ['reset-auth'], ['recover'], ['import', '--file=/nonexistent']] as const;
  const withAccounts = [readArgs, ['reset-auth'], ['recover'], ['import', '--file=/nonexistent']] as const;
  const ten = Array.from({ length: 10 }, (_, index) => `account-${index}=${extraIban(index + 100)}`).join(',');
  const eleven = Array.from({ length: 11 }, (_, index) => `account-${index}=${extraIban(index + 100)}`).join(',');

  test.each([
    ['a missing account key', { FINANCE_TRACKER_ACCOUNT_KEY: undefined }, withAccounts, 'accountKeyMissing', 'FINANCE_TRACKER_ACCOUNT_KEY'],
    ['an empty account key', { FINANCE_TRACKER_ACCOUNT_KEY: '' }, withAccounts, 'accountKeyMissing', 'FINANCE_TRACKER_ACCOUNTS'],
    ['no account settings at all', noAccountsEnv, withAccounts, 'accountKeyMissing', 'FINANCE_TRACKER_ACCOUNT_KEY'],
    [
      'an IBAN without an account key',
      { FINANCE_TRACKER_ACCOUNT_KEY: undefined },
      [['accounts']],
      'accountKeyMissing',
      'FINANCE_TRACKER_ACCOUNT_KEY',
    ],
    ['an account key of only spaces', { FINANCE_TRACKER_ACCOUNT_KEY: '   ' }, all, 'accountKeyInvalid', 'FINANCE_TRACKER_ACCOUNT_KEY'],
    ['an account key with a line break', { FINANCE_TRACKER_ACCOUNT_KEY: 'a\nb' }, all, 'accountKeyInvalid', 'FINANCE_TRACKER_ACCOUNT_KEY'],
    [
      'an account key of 257 characters',
      { FINANCE_TRACKER_ACCOUNT_KEY: `SYNTHETIC_ACCOUNT_CANARY${'k'.repeat(233)}` },
      all,
      'accountKeyInvalid',
      'FINANCE_TRACKER_ACCOUNT_KEY',
    ],
    ['a missing IBAN', { FINANCE_TRACKER_IBAN: undefined }, all, 'ibanMissing', 'FINANCE_TRACKER_IBAN'],
    ['an empty IBAN', { FINANCE_TRACKER_IBAN: '' }, withAccounts, 'ibanMissing', 'FINANCE_TRACKER_IBAN'],
    ['a foreign IBAN', { FINANCE_TRACKER_IBAN: 'FR7630006000011234567890189' }, all, 'ibanInvalid', 'FINANCE_TRACKER_IBAN'],
    ['a short IBAN', { FINANCE_TRACKER_IBAN: 'DE5750010517' }, all, 'ibanInvalid', 'FINANCE_TRACKER_IBAN'],
    ['a lower-case IBAN', { FINANCE_TRACKER_IBAN: 'de57500105170000000042' }, all, 'ibanInvalid', 'FINANCE_TRACKER_IBAN'],
    ['an IBAN with a wrong check sum', { FINANCE_TRACKER_IBAN: 'DE58500105170000000042' }, all, 'ibanInvalid', 'FINANCE_TRACKER_IBAN'],
    ['an IBAN with check digits 00', { FINANCE_TRACKER_IBAN: 'DE00500105170000000000' }, all, 'ibanInvalid', 'FINANCE_TRACKER_IBAN'],
    ['an IBAN of another bank', { FINANCE_TRACKER_IBAN: 'DE89370400440532013000' }, all, 'ibanInvalid', 'FINANCE_TRACKER_IBAN'],
    ['an IBAN with a leading space', { FINANCE_TRACKER_IBAN: ` ${giro.iban}` }, all, 'ibanInvalid', 'FINANCE_TRACKER_IBAN'],
    ['an IBAN that is not one', { FINANCE_TRACKER_IBAN: 'x' }, all, 'ibanInvalid', 'FINANCE_TRACKER_IBAN'],
    ['11 accounts', list(eleven), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    [
      'a repeated account name',
      list(`${entry(giro)},SYNTHETIC_NAME_CANARY=${extraA.iban},SYNTHETIC_NAME_CANARY=${extraB.iban}`),
      all,
      'accountsInvalid',
      'FINANCE_TRACKER_ACCOUNTS',
    ],
    ['a repeated IBAN', list(`${entry(giro)},${extraA.accountKey}=${giro.iban}`), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    ['an account entry without =', list(`${entry(giro)},${extraA.iban}`), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    ['an account entry without a name', list(`=${giro.iban}`), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    [
      'an account name that is empty after trimming',
      list(`${entry(giro)}, \t=${extraA.iban}`),
      all,
      'accountsInvalid',
      'FINANCE_TRACKER_ACCOUNTS',
    ],
    ['an account entry without an IBAN', list(`${giro.accountKey}=`), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    ['an empty account entry', list(`${entry(giro)},`), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    ['an invalid IBAN in the list', list(`${giro.accountKey}=DE58500105170000000042`), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    [
      'an IBAN of another bank in the list',
      list(`${giro.accountKey}=DE89370400440532013000`),
      all,
      'accountsInvalid',
      'FINANCE_TRACKER_ACCOUNTS',
    ],
    ['an account name with a control character', list(`a\tb=${giro.iban}`), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    ['an account name of 257 characters', list(`${'k'.repeat(257)}=${giro.iban}`), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    ['two = in one account entry', list(`${entry(giro)}=x`), all, 'accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    [
      'an account list beside the account key and IBAN',
      { FINANCE_TRACKER_ACCOUNTS: entry(giro) },
      all,
      'accountsConflict',
      'FINANCE_TRACKER_ACCOUNTS',
    ],
    [
      'an account list beside the account key',
      { FINANCE_TRACKER_ACCOUNTS: entry(giro), FINANCE_TRACKER_IBAN: undefined },
      all,
      'accountsConflict',
      'FINANCE_TRACKER_IBAN',
    ],
    [
      'an account list beside the IBAN',
      { FINANCE_TRACKER_ACCOUNTS: entry(giro), FINANCE_TRACKER_ACCOUNT_KEY: undefined },
      all,
      'accountsConflict',
      'FINANCE_TRACKER_ACCOUNT_KEY',
    ],
    ['a missing depot list', depots(undefined), [['depot']], 'depotsMissing', 'FINANCE_TRACKER_DEPOTS'],
    ['an empty depot list', { ...noAccountsEnv, ...depots('') }, [['depot']], 'depotsMissing', 'FINANCE_TRACKER_DEPOTS'],
    [
      '11 depots',
      depots(Array.from({ length: 11 }, (_, index) => `depot-${index}=${index + 1}`).join(',')),
      all,
      'depotsInvalid',
      'FINANCE_TRACKER_DEPOTS',
    ],
    ['a repeated depot name', depots(`${depotEntry(depot)},${depot.depotKey}=46`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    [
      'a repeated depot number',
      depots(`${depotEntry(depot)},${otherDepot.depotKey}=${depot.depotNumber}`),
      all,
      'depotsInvalid',
      'FINANCE_TRACKER_DEPOTS',
    ],
    [
      'a depot number repeated after zero padding',
      depots(`${depotEntry(depot)},${otherDepot.depotKey}=45`),
      all,
      'depotsInvalid',
      'FINANCE_TRACKER_DEPOTS',
    ],
    ['a depot entry without =', depots(`${depotEntry(depot)},46`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['a depot entry without a name', depots('=46'), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['a depot entry without a number', depots(`${depot.depotKey}=`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['an empty depot entry', depots(`${depotEntry(depot)},`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['a depot number of 11 digits', depots(`${depot.depotKey}=12345678901`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['a depot number with a letter', depots(`${depot.depotKey}=4a`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['a negative depot number', depots(`${depot.depotKey}=-46`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['a depot name of only spaces', depots('   =46'), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['a depot name with a control character', depots('a\tb=46'), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['a depot name of 257 characters', depots(`${'k'.repeat(257)}=46`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['two = in one depot entry', depots(`${depotEntry(depot)}=x`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['a depot name that the account uses', depots(`${giro.accountKey}=46`), all, 'depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    [
      'a depot name that a listed account uses',
      { ...list(`${entry(giro)},${entry(extraA)}`), ...depots(`${extraA.accountKey}=46`) },
      all,
      'depotsInvalid',
      'FINANCE_TRACKER_DEPOTS',
    ],
    [
      'an invalid account list beside an invalid depot list',
      { ...list('giro'), ...depots('x') },
      all,
      'accountsInvalid',
      'FINANCE_TRACKER_ACCOUNTS',
    ],
  ] as const)(
    'refuses %s with its fixed message, naming the variable without echoing its value',
    async (_name, env, commands, problem, variable) => {
      const message = setupMessages[problem];
      expect(message).toContain(variable);
      for (const args of commands) {
        const result = await live.run('initial', { args, env: { ...depotEnv, ...env } });
        expectRefused(result, message, env);
      }
    },
  );

  test.each([
    ['an account key of 256 characters', { FINANCE_TRACKER_ACCOUNT_KEY: 'k'.repeat(256) }, [readArgs, ['accounts'], ['depot']]],
    ['ten accounts', list(ten), [readArgs, ['accounts'], ['depot']]],
    [
      'a list with spaces around names and IBANs',
      list(`${entry(giro)}, ${extraA.accountKey}=${extraA.iban} , ${extraB.accountKey} = ${extraB.iban}`),
      [readArgs, ['accounts']],
    ],
    ['no accounts beside the depots', noAccountsEnv, [['accounts'], ['depot']]],
    ['an empty account list', list(''), [['accounts'], ['depot']]],
    [
      'ten depots',
      { ...noAccountsEnv, ...depots(Array.from({ length: 10 }, (_, index) => `depot-${index}=${index + 1}`).join(',')) },
      [['depot']],
    ],
    [
      'a depot list with spaces next to the account',
      depots(` ${depot.depotKey} = ${depot.depotNumber} ,${depotEntry(otherDepot)}`),
      [readArgs, ['depot']],
    ],
    ['any FINANCE_TRACKER_PRODUCT_ID', { FINANCE_TRACKER_PRODUCT_ID: 'bad!' }, [readArgs, ['accounts'], ['depot']]],
  ] as const)('accepts %s and goes on to the database settings', async (_name, env, commands) => {
    for (const args of commands) {
      const result = await live.run('initial', { args, env: { ...depotEnv, ...env, ...noPassword } });
      expectRefused(result, setupMessages.databasePasswordMissing);
    }
  });

  test.each([
    ['a missing database password', { DATABASE_PASSWORD: undefined }, 'databasePasswordMissing', 'DATABASE_PASSWORD'],
    ['an empty database password', { DATABASE_PASSWORD: '' }, 'databasePasswordMissing', 'DATABASE_PASSWORD'],
    ['an invalid database port', { DATABASE_PORT: 'SYNTHETIC_PORT_CANARY' }, 'databasePortInvalid', 'DATABASE_PORT'],
    ['a database host with a control character', { DATABASE_HOST: 'SYNTHETIC\nHOST_CANARY' }, 'databaseSettingInvalid', 'DATABASE_HOST'],
    ['a missing session key', { FINANCE_TRACKER_SESSION_KEY: undefined }, 'sessionKeyMissing', 'FINANCE_TRACKER_SESSION_KEY'],
    ['a short session key', { FINANCE_TRACKER_SESSION_KEY: 'SHORT_KEY_CANARY' }, 'sessionKeyInvalid', 'FINANCE_TRACKER_SESSION_KEY'],
    [
      'a long session key',
      { FINANCE_TRACKER_SESSION_KEY: 'SYNTHETIC_KEY_CANARY'.repeat(52) },
      'sessionKeyInvalid',
      'FINANCE_TRACKER_SESSION_KEY',
    ],
  ] as const)(
    'refuses %s before any prompt or file read, naming the variable without echoing its value',
    async (_name, env, problem, variable) => {
      const message = setupMessages[problem];
      expect(message).toContain(variable);
      for (const args of [readArgs, ['reset-auth'], ['recover'], ['import', `--file=${live.scratch}`]]) {
        expectRefused(await live.run('initial', { args, env }), message, env);
      }
    },
  );

  test.each([
    ['a missing file', 'absent'],
    ['a directory', 'directory'],
    ['a file over 16 MiB', ' '.repeat(16 * 1024 * 1024 + 1)],
    ['a file that is not UTF-8', Buffer.from([0x7b, 0xff, 0x7d])],
  ] as const)('refuses to import %s', async (_name, content) => {
    const path =
      content === 'directory'
        ? live.scratch
        : content === 'absent'
          ? `${live.scratch}/absent.json`
          : await live.writeFile(content, 'unreadable.json');
    const result = await live.run('initial', { args: ['import', `--file=${path}`] });
    expectRefused(result, setupMessages.importFileUnreadable);
    expect(setupMessages.importFileUnreadable).toContain('--file');
  });

  test.each([
    ['read', readArgs, { terminal: new FakeTerminal([], false) }],
    ['accounts', ['accounts'], { terminal: new FakeTerminal([], false), env: noAccountsEnv }],
    ['depot', ['depot'], { terminal: new FakeTerminal([], false), env: { ...noAccountsEnv, ...depotEnv } }],
    ['read', readArgs, { stdoutIsTty: false }],
    ['read', readArgs, { env: { CI: 'true' } }],
    ['read', readArgs, { env: { CI: '' } }],
    ['read', readArgs, { env: { CI: '0' } }],
    ['read', readArgs, { env: { CI: 'false' } }],
    ['depot', ['depot'], { env: { ...depotEnv, CI: 'true' } }],
  ] as const)('%s needs an interactive terminal outside CI (%#)', async (command, args, options) => {
    expectRefused(await live.run('initial', { args, ...options }), notInteractive(command));
  });
});

describe('the product ID in config.yaml', () => {
  const live = useLiveCheck('none');
  const bankRuns: readonly { args: readonly string[]; env: Env; tty: boolean }[] = [
    { args: readArgs, env: {}, tty: true },
    { args: ['accounts'], env: noAccountsEnv, tty: false },
    { args: ['depot', '--diagnose'], env: { CI: 'true' }, tty: true },
  ];

  test.each([
    ['no file', 'absent', setupMessages.productIdMissing],
    ['a null product ID', serializeConfigDocument(defaultAppConfig), setupMessages.productIdMissing],
    ['an unknown key', 'version: 1\nsurprise: SYNTHETIC_CONFIG_CANARY\n', configProblemMessage({ kind: 'configKeyUnknown' })],
    [
      'an invalid product ID',
      serializeConfigDocument(defaultAppConfig).replace('productId: null', 'productId: "bad!"'),
      configProblemMessage({ kind: 'configValueInvalid', path: 'fints.productId' }),
    ],
    ['a directory', 'directory', configProblemMessage({ kind: 'configUnreadable' })],
  ] as const)('a bank command refuses %s before the terminal check and leaves config.yaml as it was', async (_name, content, message) => {
    await live.replaceConfig(content);
    const before = content === 'absent' ? undefined : await stat(live.configPath);
    for (const run of bankRuns) {
      const env = { ...depotEnv, FINANCE_TRACKER_PRODUCT_ID: fakeIng.productId, ...run.env };
      const result = await live.run('initial', { args: run.args, env, ...(run.tty ? {} : { terminal: new FakeTerminal([], false) }) });
      expectRefused(result, message);
      expect(result.err.join('')).not.toContain('SYNTHETIC_CONFIG_CANARY');
    }
    if (content === 'absent') expect(await Bun.file(live.configPath).exists()).toBe(false);
    else {
      expect((await stat(live.configPath)).mtimeMs).toBe(before?.mtimeMs ?? -1);
      if (content !== 'directory') expect(await readFile(live.configPath, 'utf8')).toBe(content);
    }
    expect(setupMessages.productIdMissing).toContain('PUT /api/admin/settings');
    expect(setupMessages.productIdMissing).not.toContain('FINANCE_TRACKER_PRODUCT_ID');
  });

  test('the settings and the window are checked before config.yaml', async () => {
    await live.replaceConfig('absent');
    expectRefused(await live.run('initial', { env: { FINANCE_TRACKER_IBAN: undefined } }), setupMessages.ibanMissing);
    expectRefused(await live.run('initial', { env: noPassword }), setupMessages.databasePasswordMissing);
    expectRefused(await live.run('initial', { args: ['read', '--from=2026-01-01', '--to=2026-02-01'] }), setupMessages.windowInvalid);
  });
});

describe.skipIf(!databaseAvailable)('without a bank', () => {
  const live = useLiveCheck('perTest');

  test.each(['absent', 'directory'] as const)(
    'import, reset-auth and recover never read config.yaml (%s) or FINANCE_TRACKER_PRODUCT_ID',
    async (content) => {
      await live.replaceConfig(content);
      const file = await live.writeFile(importFileText());
      const runs = [];
      for (const args of [['reset-auth'], ['reset-auth', '--discard-session'], ['recover'], ['import', `--file=${file}`]]) {
        runs.push(await live.run('initial', { args, env: { FINANCE_TRACKER_PRODUCT_ID: fakeIng.productId } }));
      }
      expect(runs.map((result) => [result.code, result.err, result.counts.factory, result.out[0]])).toEqual([
        [0, [], 0, 'Authentication reset. The next read logs in again.'],
        [0, [], 0, 'Authentication reset and the saved FinTS session discarded. The next read logs in again.'],
        [0, [], 0, 'Nothing to recover.'],
        [0, [], 0, 'imported: 1 new, 0 already saved.'],
      ]);
      if (content === 'absent') expect(await Bun.file(live.configPath).exists()).toBe(false);
      else expect((await stat(live.configPath)).isDirectory()).toBe(true);
    },
  );

  test('waits up to 30 seconds for the database, then refuses before any prompt without naming it', async () => {
    const missing = databaseEnv({ ...live.database(), name: 'ft_missing_database' });
    const file = await live.writeFile(importFileText());
    for (const args of [readArgs, ['import', `--file=${file}`]]) {
      const result = await live.run('initial', { args, env: missing });
      expect(result.code).toBe(2);
      expect(result.err).toEqual(['Waiting up to 30 seconds for the database.\n', `${setupMessages.databaseUnavailable}\n`]);
      expect(result.out).toEqual([]);
      expect(result.counts).toEqual({ factory: 0, wire: 0 });
      expect(result.terminal.rawModes).toEqual([]);
      expect(result.err.join('')).not.toContain('ft_missing_database');
      expect(setupMessages.databaseUnavailable).toContain('DATABASE_HOST');
      expect(result.sleeps.every((ms) => ms > 0 && ms <= 1000)).toBe(true);
      expect(result.sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(30_000);
    }

    const name = `ft_test_late_${crypto.randomUUID().replaceAll('-', '')}`;
    let created = false;
    try {
      const late = await live.run('initial', {
        args: ['reset-auth'],
        env: databaseEnv({ ...live.database(), name }),
        onSleep: async () => {
          if (created) return;
          created = true;
          await live.withSql((sql) => sql.unsafe(`create database ${name}`));
        },
      });
      expect(late.code).toBe(0);
      expect(late.out).toEqual(['Authentication reset. The next read logs in again.']);
      expect(late.err).toEqual(['Waiting up to 30 seconds for the database.\n']);
      expect(late.sleeps).toEqual([1000]);
    } finally {
      await live.withSql((sql) => sql.unsafe(`drop database if exists ${name} with (force)`));
    }
  });
});

describe('the command in a process', () => {
  const command = fileURLToPath(new URL('../../scripts/live-check.ts', import.meta.url));
  const backend = fileURLToPath(new URL('../../', import.meta.url));
  const spawn = (args: readonly string[], options: { cwd?: string; env?: Record<string, string> } = {}) => {
    const result = Bun.spawnSync([process.execPath, ...args], {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env: { TMPDIR: process.env.TMPDIR ?? '/tmp', HOME: process.env.TMPDIR ?? '/tmp', ...options.env },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  };

  test('exits 2 on a usage error without echoing it, and on a read whose stdin is not a terminal', async () => {
    expect(spawn(['run', '--no-env-file', 'live-check', '--mode=SYNTHETIC_ARGV_CANARY'], { cwd: backend })).toEqual({
      code: 2,
      out: '',
      err: `${setupMessages.usage}\n`,
    });
    const { path } = await newConfigFile({ productId: fakeIng.productId });
    const yesterday = daysBefore(accountDay(new Date()), 1);
    const env = {
      FINANCE_TRACKER_ACCOUNT_KEY: fakeIng.accountKey,
      FINANCE_TRACKER_IBAN: fakeIng.iban,
      FINANCE_TRACKER_CONFIG_FILE: path,
      ...databaseEnv(unusedDatabase),
      FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
    };
    expect(spawn(['--no-env-file', command, 'read', `--from=${yesterday}`, `--to=${yesterday}`], { env })).toEqual({
      code: 2,
      out: '',
      err: `${notInteractive('read')}\n`,
    });
  });
});
