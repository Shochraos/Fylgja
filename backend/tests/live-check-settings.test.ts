import { describe, expect, test } from 'bun:test';
import { checkWindow, type LiveConfig, parseCommand, readLiveConfig, setupMessages } from '../src/live-check/settings';
import { expectPrivateOutput } from './fixtures/canaries';

const giro = { accountKey: 'ing-giro-fixture', iban: 'DE57500105170000000042' };
const extraA = { accountKey: 'ing-extra-a-fixture', iban: 'DE30500105170000000043' };
const extraB = { accountKey: 'ing-extra-b-fixture', iban: 'DE03500105170000000044' };
const productId = 'SYNTHETIC-ING-PRODUCT';
const validConfig: LiveConfig = { productId, accounts: [giro] };
const validEnv = {
  FINANCE_TRACKER_ACCOUNT_KEY: giro.accountKey,
  FINANCE_TRACKER_IBAN: giro.iban,
  FINANCE_TRACKER_PRODUCT_ID: productId,
};
const required = { requireAccounts: true } as const;
const optional = { requireAccounts: false } as const;
const listEnv = (list: string) => ({ FINANCE_TRACKER_ACCOUNTS: list, FINANCE_TRACKER_PRODUCT_ID: productId });
const entry = ({ accountKey, iban }: { accountKey: string; iban: string }) => `${accountKey}=${iban}`;
const extraIban = (index: number) => {
  const national = `50010517${String(index).padStart(10, '0')}`;
  const check = 98n - (BigInt(`${national}131400`) % 97n);
  return `DE${String(check).padStart(2, '0')}${national}`;
};

describe('parseCommand', () => {
  const parse = (args: readonly string[]) => parseCommand(args);

  test('accepts read with a window', () => {
    expect(parse(['read', '--from=2026-01-01', '--to=2026-01-31'])).toEqual({
      kind: 'read',
      from: '2026-01-01',
      to: '2026-01-31',
      diagnose: false,
    });
  });

  test('accepts options in any order', () => {
    expect(parse(['read', '--to=2026-01-31', '--from=2026-01-01'])).toEqual({
      kind: 'read',
      from: '2026-01-01',
      to: '2026-01-31',
      diagnose: false,
    });
  });

  test('accepts --diagnose on read', () => {
    const flagged = parse(['read', '--from=2026-01-01', '--to=2026-01-31', '--diagnose']);
    expect(flagged).toEqual({ kind: 'read', from: '2026-01-01', to: '2026-01-31', diagnose: true });
    const first = parse(['read', '--diagnose', '--from=2026-01-01', '--to=2026-01-31']);
    expect(first?.kind).toBe('read');
    expectPrivateOutput(JSON.stringify([flagged, first]), '');
  });

  test.each([
    [['read', '--from=2026-01-01', '--to=2026-01-31', '--diagnose=1']],
    [['read', '--from=2026-01-01', '--to=2026-01-31', '--diagnose', '--diagnose']],
    [['read', '--diagnose']],
    [['reset-auth', '--diagnose']],
    [['recover', '--diagnose']],
    [['import', '--file=/f', '--diagnose']],
  ] as const)('rejects the diagnose flag in %p', (args) => {
    const parsed = parse(args);
    expect(parsed).toBeUndefined();
    expectPrivateOutput(String(parsed), '');
  });

  test('names every command in the usage message', () => {
    expect(setupMessages.usage).toBe(
      'Usage: read --from=YYYY-MM-DD --to=YYYY-MM-DD [--diagnose] | accounts | reset-auth [--discard-session] | recover | import --file=PATH',
    );
    expectPrivateOutput(setupMessages.usage, '');
  });

  test('accepts reset-auth and recover', () => {
    expect(parse(['reset-auth'])).toEqual({ kind: 'reset-auth', discardSession: false });
    expect(parse(['recover'])).toEqual({ kind: 'recover' });
  });

  test('accepts accounts without arguments', () => {
    expect(parse(['accounts'])).toEqual({ kind: 'accounts' });
  });

  test('accepts reset-auth with --discard-session', () => {
    expect(parse(['reset-auth', '--discard-session'])).toEqual({ kind: 'reset-auth', discardSession: true });
  });

  test('accepts import with a file', () => {
    expect(parse(['import', '--file=rel/bookings.json'])).toEqual({ kind: 'import', file: 'rel/bookings.json' });
  });

  test.each([
    [[]],
    [['read']],
    [['read', '--from=2026-01-01']],
    [['read', '--to=2026-01-31']],
    [['read', '--from', '2026-01-01', '--to=2026-01-31']],
    [['read', '--from=2026-01-01', '--from=2026-01-02', '--to=2026-01-31']],
    [['read', '--from=2026-01-01', '--to=2026-01-31', '--dir=/a']],
    [['read', '--from=2026-01-01', '--to=2026-01-31', '--mode=live']],
    [['read', '--from=', '--to=2026-01-31']],
    [['read', '--from=2026-01-01', '--to=2026-01-31', 'extra']],
    [['reset-auth', '--from=2026-01-01']],
    [['recover', '--to=2026-01-31']],
    [['reset-auth', '--dir=/d']],
    [['recover', '--dir=/d']],
    [['reset-auth', 'extra']],
    [['reset-auth', '--discard-session', '--discard-session']],
    [['reset-auth', '--other']],
    [['reset-auth', '--discard-session=1']],
    [['recover', '--discard-session']],
    [['accounts', '--diagnose']],
    [['accounts', 'extra']],
    [['accounts', '--from=2026-01-01']],
    [['import']],
    [['import', '--file=']],
    [['import', '--file']],
    [['import', '--file=/a', '--file=/b']],
    [['import', '--file=/a', '--dir=/d']],
    [['fetch']],
  ] as const)('rejects %p', (args) => {
    expect(parse(args)).toBeUndefined();
  });
});

describe('readLiveConfig', () => {
  test('returns the configured account', () => {
    expect(readLiveConfig(validEnv, required)).toEqual(validConfig);
  });

  test('accepts an accountKey of 256 characters and a productId of 25', () => {
    const env = { ...validEnv, FINANCE_TRACKER_ACCOUNT_KEY: 'k'.repeat(256), FINANCE_TRACKER_PRODUCT_ID: 'A'.repeat(25) };
    expect(readLiveConfig(env, required)).toEqual({
      productId: 'A'.repeat(25),
      accounts: [{ accountKey: 'k'.repeat(256), iban: giro.iban }],
    });
  });

  test.each([
    ['FINANCE_TRACKER_ACCOUNT_KEY', 'accountKeyMissing'],
    ['FINANCE_TRACKER_IBAN', 'ibanMissing'],
    ['FINANCE_TRACKER_PRODUCT_ID', 'productIdMissing'],
  ] as const)('names a missing or empty %s', (variable, problem) => {
    expect(readLiveConfig({ ...validEnv, [variable]: undefined }, required)).toBe(problem);
    expect(readLiveConfig({ ...validEnv, [variable]: '' }, required)).toBe(problem);
  });

  test.each([
    ['FINANCE_TRACKER_ACCOUNT_KEY', ' ', 'accountKeyInvalid'],
    ['FINANCE_TRACKER_ACCOUNT_KEY', 'a\nb', 'accountKeyInvalid'],
    ['FINANCE_TRACKER_ACCOUNT_KEY', 'k'.repeat(257), 'accountKeyInvalid'],
    ['FINANCE_TRACKER_IBAN', 'FR7630006000011234567890189', 'ibanInvalid'],
    ['FINANCE_TRACKER_IBAN', 'DE5750010517', 'ibanInvalid'],
    ['FINANCE_TRACKER_IBAN', 'de57500105170000000042', 'ibanInvalid'],
    ['FINANCE_TRACKER_IBAN', 'DE58500105170000000042', 'ibanInvalid'],
    ['FINANCE_TRACKER_IBAN', 'DE00500105170000000000', 'ibanInvalid'],
    ['FINANCE_TRACKER_IBAN', 'DE89370400440532013000', 'ibanInvalid'],
    ['FINANCE_TRACKER_IBAN', ` ${giro.iban}`, 'ibanInvalid'],
    ['FINANCE_TRACKER_PRODUCT_ID', 'a b', 'productIdInvalid'],
    ['FINANCE_TRACKER_PRODUCT_ID', 'A'.repeat(26), 'productIdInvalid'],
  ] as const)('rejects %s=%p', (variable, value, problem) => {
    expect(readLiveConfig({ ...validEnv, [variable]: value }, required)).toBe(problem);
  });

  test('checks the variables in a fixed order', () => {
    expect(readLiveConfig({}, required)).toBe('accountKeyMissing');
    expect(readLiveConfig({ FINANCE_TRACKER_ACCOUNT_KEY: giro.accountKey }, required)).toBe('ibanMissing');
    expect(readLiveConfig({ FINANCE_TRACKER_ACCOUNT_KEY: giro.accountKey, FINANCE_TRACKER_IBAN: 'x' }, required)).toBe('ibanInvalid');
  });

  test('reads an account list in its order', () => {
    const list = [giro, extraA, extraB].map(entry).join(',');
    expect(readLiveConfig(listEnv(list), required)).toEqual({ productId, accounts: [giro, extraA, extraB] });
  });

  test('trims the name and the IBAN of each entry', () => {
    const list = `${giro.accountKey}=${giro.iban}, ${extraA.accountKey}=${extraA.iban} , ${extraB.accountKey} = ${extraB.iban}`;
    expect(readLiveConfig(listEnv(list), required)).toEqual({ productId, accounts: [giro, extraA, extraB] });
    expect(readLiveConfig(listEnv(`a=${giro.iban}, b=${extraA.iban}`), required)).toEqual({
      productId,
      accounts: [
        { accountKey: 'a', iban: giro.iban },
        { accountKey: 'b', iban: extraA.iban },
      ],
    });
  });

  test('refuses a name that is empty after trimming', () => {
    expect(readLiveConfig(listEnv(` =${giro.iban}`), required)).toBe('accountsInvalid');
    expect(readLiveConfig(listEnv(`${entry(giro)}, \t=${extraA.iban}`), optional)).toBe('accountsInvalid');
  });

  test('accepts one and ten entries', () => {
    expect(readLiveConfig(listEnv(entry(giro)), required)).toEqual(validConfig);
    const ten = Array.from({ length: 10 }, (_, index) => ({ accountKey: `account-${index}`, iban: extraIban(index + 100) }));
    expect(readLiveConfig(listEnv(ten.map(entry).join(',')), required)).toEqual({ productId, accounts: ten });
  });

  test.each([
    ['11 entries', Array.from({ length: 11 }, (_, index) => `account-${index}=${extraIban(index + 100)}`).join(',')],
    ['a duplicate name', `${entry(giro)},${giro.accountKey}=${extraA.iban}`],
    ['a duplicate IBAN', `${entry(giro)},${extraA.accountKey}=${giro.iban}`],
    ['an entry without =', `${entry(giro)},${extraA.iban}`],
    ['an entry without a name', `=${giro.iban}`],
    ['an entry without an IBAN', `${giro.accountKey}=`],
    ['an empty entry', `${entry(giro)},`],
    ['an invalid IBAN', `${giro.accountKey}=DE58500105170000000042`],
    ['an IBAN of another bank', `${giro.accountKey}=DE89370400440532013000`],
    ['a name of only spaces', `   =${giro.iban}`],
    ['a name with a control character', `a\tb=${giro.iban}`],
    ['a name of 257 characters', `${'k'.repeat(257)}=${giro.iban}`],
    ['two = in one entry', `${giro.accountKey}=${giro.iban}=x`],
  ] as const)('rejects a list with %s', (_name, list) => {
    expect(readLiveConfig(listEnv(list), required)).toBe('accountsInvalid');
    expect(readLiveConfig(listEnv(list), optional)).toBe('accountsInvalid');
  });

  test('refuses the list together with the legacy pair or either part of it', () => {
    const list = entry(giro);
    expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_ACCOUNTS: list }, required)).toBe('accountsConflict');
    expect(readLiveConfig({ ...listEnv(list), FINANCE_TRACKER_ACCOUNT_KEY: giro.accountKey }, required)).toBe('accountsConflict');
    expect(readLiveConfig({ ...listEnv(list), FINANCE_TRACKER_IBAN: giro.iban }, optional)).toBe('accountsConflict');
  });

  test('reads the legacy pair as a one-entry list', () => {
    expect(readLiveConfig(validEnv, required)).toEqual({ productId, accounts: [giro] });
    expect(readLiveConfig(validEnv, optional)).toEqual({ productId, accounts: [giro] });
  });

  test('needs accounts only when asked to', () => {
    const env = { FINANCE_TRACKER_PRODUCT_ID: productId };
    expect(readLiveConfig(env, required)).toBe('accountKeyMissing');
    expect(readLiveConfig(env, optional)).toEqual({ productId, accounts: [] });
    expect(readLiveConfig({ ...env, FINANCE_TRACKER_ACCOUNTS: '' }, optional)).toEqual({ productId, accounts: [] });
    expect(readLiveConfig({}, optional)).toBe('productIdMissing');
  });

  test('still checks a partial legacy pair when accounts are optional', () => {
    expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_IBAN: undefined }, optional)).toBe('ibanMissing');
    expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_ACCOUNT_KEY: undefined }, optional)).toBe('accountKeyMissing');
  });

  test('checks the product ID after the account list', () => {
    expect(readLiveConfig({ FINANCE_TRACKER_ACCOUNTS: 'giro' }, required)).toBe('accountsInvalid');
    expect(readLiveConfig({ FINANCE_TRACKER_ACCOUNTS: entry(giro) }, required)).toBe('productIdMissing');
  });
});

describe('checkWindow', () => {
  const now = new Date('2026-02-01T12:00:00Z');

  test('accepts a closed window', () => {
    expect(checkWindow('2026-01-01', '2026-01-31', now)).toBe(true);
    expect(checkWindow('2026-01-31', '2026-01-31', now)).toBe(true);
  });

  test('rejects a window that is not closed', () => {
    expect(checkWindow('2026-01-01', '2026-02-01', now)).toBe(false);
    expect(checkWindow('2026-01-01', '2026-02-02', now)).toBe(false);
  });

  test('rejects from after to', () => {
    expect(checkWindow('2026-01-31', '2026-01-01', now)).toBe(false);
  });

  test('limits the window to 90 days back', () => {
    expect(checkWindow('2025-11-02', '2026-01-31', now)).toBe(false);
    expect(checkWindow('2025-11-03', '2026-01-31', now)).toBe(true);
  });

  test('rejects impossible dates', () => {
    expect(checkWindow('2026-02-30', '2026-02-30', now)).toBe(false);
    expect(checkWindow('2026-01-01', '2026-1-31', now)).toBe(false);
    expect(checkWindow('', '', now)).toBe(false);
  });

  test('uses the Berlin calendar day', () => {
    expect(checkWindow('2026-01-01', '2026-02-01', new Date('2026-02-01T23:30:00Z'))).toBe(true);
  });
});

describe('setupMessages', () => {
  test('are single lines without placeholders', () => {
    for (const message of Object.values(setupMessages)) {
      expect(message).not.toContain('{');
      expect(message).not.toContain('\n');
      expect(message.length).toBeGreaterThan(0);
    }
  });

  test('covers every problem', () => {
    expect(Object.keys(setupMessages).sort()).toEqual(
      [
        'accountKeyInvalid',
        'accountKeyMissing',
        'accountsConflict',
        'accountsInvalid',
        'databaseUnavailable',
        'databaseUrlInvalid',
        'databaseUrlMissing',
        'ibanInvalid',
        'ibanMissing',
        'importFileUnreadable',
        'productIdInvalid',
        'productIdMissing',
        'sessionKeyInvalid',
        'sessionKeyMissing',
        'usage',
        'windowInvalid',
      ].sort(),
    );
  });

  test('names the account list problems verbatim', () => {
    expect(setupMessages.accountsInvalid).toBe(
      'FINANCE_TRACKER_ACCOUNTS must list 1 to 10 entries as name=IBAN, separated by commas, with unique names and valid ING IBANs.',
    );
    expect(setupMessages.accountsConflict).toBe(
      'Set either FINANCE_TRACKER_ACCOUNTS or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN, not both.',
    );
    expect(setupMessages.accountKeyMissing).toBe(
      'Set FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN, first.',
    );
  });

  test.each([
    ['accountsInvalid', 'FINANCE_TRACKER_ACCOUNTS'],
    ['accountsConflict', 'FINANCE_TRACKER_ACCOUNTS'],
    ['accountKeyMissing', 'FINANCE_TRACKER_ACCOUNTS'],
    ['accountKeyMissing', 'FINANCE_TRACKER_ACCOUNT_KEY'],
    ['accountKeyInvalid', 'FINANCE_TRACKER_ACCOUNT_KEY'],
    ['ibanMissing', 'FINANCE_TRACKER_IBAN'],
    ['ibanInvalid', 'FINANCE_TRACKER_IBAN'],
    ['productIdMissing', 'FINANCE_TRACKER_PRODUCT_ID'],
    ['productIdInvalid', 'FINANCE_TRACKER_PRODUCT_ID'],
    ['databaseUrlMissing', 'DATABASE_URL'],
    ['databaseUrlInvalid', 'DATABASE_URL'],
    ['databaseUnavailable', 'DATABASE_URL'],
    ['sessionKeyMissing', 'FINANCE_TRACKER_SESSION_KEY'],
    ['sessionKeyInvalid', 'FINANCE_TRACKER_SESSION_KEY'],
    ['importFileUnreadable', '--file'],
  ] as const)('%s names %s', (problem, variable) => {
    expect(setupMessages[problem]).toContain(variable);
    expectPrivateOutput(setupMessages[problem], '');
  });

  test('importFileUnreadable says the file must be readable by the user running the command', () => {
    expect(setupMessages.importFileUnreadable).toBe(
      'Could not read the file given by --file. It must be a regular UTF-8 file of at most 16 MiB that the user running this command can read; in Docker, that is the container user.',
    );
  });

  test('messages name commands without a launcher, so they fit Docker and Bun alike', () => {
    for (const message of Object.values(setupMessages)) expect(message).not.toContain('bun run');
  });

  test('accountKeyInvalid also covers a key of only spaces', () => {
    expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_ACCOUNT_KEY: '   ' }, required)).toBe('accountKeyInvalid');
    expect(setupMessages.accountKeyInvalid).toBe(
      'FINANCE_TRACKER_ACCOUNT_KEY must be 1 to 256 characters, not only spaces, and without control characters.',
    );
  });

  test('no longer mentions a data directory or config.json', () => {
    for (const message of Object.values(setupMessages)) {
      expect(message).not.toContain('--dir');
      expect(message).not.toContain('config.json');
    }
  });
});
