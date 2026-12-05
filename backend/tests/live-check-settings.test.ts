import { describe, expect, test } from 'bun:test';
import { checkWindow, type LiveConfig, parseCommand, readLiveConfig, setupMessages } from '../src/live-check/settings';
import { expectPrivateOutput } from './fixtures/canaries';

const giro = { accountKey: 'ing-giro-fixture', iban: 'DE57500105170000000042' };
const extraA = { accountKey: 'ing-extra-a-fixture', iban: 'DE30500105170000000043' };
const extraB = { accountKey: 'ing-extra-b-fixture', iban: 'DE03500105170000000044' };
const productId = 'SYNTHETIC-ING-PRODUCT';
const validConfig: LiveConfig = { productId, accounts: [giro], depots: [] };
const depot = { depotKey: 'ing-depot-fixture', depotNumber: '0000000045' };
const otherDepot = { depotKey: 'ing-depot-other', depotNumber: '46' };
const validEnv = {
  FINANCE_TRACKER_ACCOUNT_KEY: giro.accountKey,
  FINANCE_TRACKER_IBAN: giro.iban,
  FINANCE_TRACKER_PRODUCT_ID: productId,
};
const required = { requireAccounts: true } as const;
const optional = { requireAccounts: false } as const;
const depotOnly = { requireAccounts: false, requireDepots: true } as const;
const listEnv = (list: string) => ({ FINANCE_TRACKER_ACCOUNTS: list, FINANCE_TRACKER_PRODUCT_ID: productId });
const entry = ({ accountKey, iban }: { accountKey: string; iban: string }) => `${accountKey}=${iban}`;
const depotEntry = ({ depotKey, depotNumber }: { depotKey: string; depotNumber: string }) => `${depotKey}=${depotNumber}`;
const depotEnv = (list: string) => ({ FINANCE_TRACKER_DEPOTS: list, FINANCE_TRACKER_PRODUCT_ID: productId });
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
      'Usage: read --from=YYYY-MM-DD --to=YYYY-MM-DD [--diagnose] | accounts | depot [--diagnose] | reset-auth [--discard-session] | recover | import --file=PATH [--owner=USERNAME]',
    );
    expectPrivateOutput(setupMessages.usage, '');
  });

  test('parses --owner before and after flags', () => {
    expect(parse(['import', '--owner=Admin', '--file=/f'])).toEqual({ kind: 'import', file: '/f', owner: 'admin' });
    expect(parse(['import', '--file=/f', '--owner=admin'])).toEqual({ kind: 'import', file: '/f', owner: 'admin' });
    expect(parse(['read', '--owner=a.b_c-1', '--from=2026-01-01', '--diagnose', '--to=2026-01-31'])).toEqual({
      kind: 'read',
      from: '2026-01-01',
      to: '2026-01-31',
      diagnose: true,
      owner: 'a.b_c-1',
    });
    expect(parse(['depot', '--diagnose', '--owner=admin'])).toEqual({ kind: 'depot', diagnose: true, owner: 'admin' });
    expect(parse(['reset-auth', '--owner=admin', '--discard-session'])).toEqual({
      kind: 'reset-auth',
      discardSession: true,
      owner: 'admin',
    });
    expect(parse(['recover', '--owner=admin'])).toEqual({ kind: 'recover', owner: 'admin' });
    expect(parse(['accounts', '--owner=admin'])).toEqual({ kind: 'accounts', owner: 'admin' });
    expect(parse(['recover'])).not.toHaveProperty('owner');
    expect(parse(['import', '--file=/f', '--owner= Admin '])).toEqual({ kind: 'import', file: '/f', owner: 'admin' });
  });

  test.each([
    [['import', '--file=/f', '--owner=']],
    [['import', '--file=/f', '--owner']],
    [['import', '--file=/f', '--owner=ab']],
    [['import', '--file=/f', `--owner=${'a'.repeat(65)}`]],
    [['import', '--file=/f', '--owner=a b c']],
    [['import', '--file=/f', '--owner=adm!n']],
    [['import', '--file=/f', '--owner=admin', '--owner=admin']],
    [['recover', '--owner=']],
  ] as const)('rejects --owner= and an invalid username as usage in %p', (args) => {
    expect(parse(args)).toBeUndefined();
  });

  test('accepts an owner of 3 and 64 characters', () => {
    expect(parse(['recover', '--owner=abc'])).toEqual({ kind: 'recover', owner: 'abc' });
    expect(parse(['recover', `--owner=${'a'.repeat(64)}`])).toEqual({ kind: 'recover', owner: 'a'.repeat(64) });
  });

  test('accepts reset-auth and recover', () => {
    expect(parse(['reset-auth'])).toEqual({ kind: 'reset-auth', discardSession: false });
    expect(parse(['recover'])).toEqual({ kind: 'recover' });
  });

  test('accepts depot with and without --diagnose', () => {
    expect(parse(['depot'])).toEqual({ kind: 'depot', diagnose: false });
    expect(parse(['depot', '--diagnose'])).toEqual({ kind: 'depot', diagnose: true });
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
    [['depot', '--diagnose', '--diagnose']],
    [['depot', '--diagnose=1']],
    [['depot', 'extra']],
    [['depot', '--from=2026-01-01']],
    [['depot', '--discard-session']],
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
      depots: [],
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
    expect(readLiveConfig(listEnv(list), required)).toEqual({ productId, accounts: [giro, extraA, extraB], depots: [] });
  });

  test('trims the name and the IBAN of each entry', () => {
    const list = `${giro.accountKey}=${giro.iban}, ${extraA.accountKey}=${extraA.iban} , ${extraB.accountKey} = ${extraB.iban}`;
    expect(readLiveConfig(listEnv(list), required)).toEqual({ productId, accounts: [giro, extraA, extraB], depots: [] });
    expect(readLiveConfig(listEnv(`a=${giro.iban}, b=${extraA.iban}`), required)).toEqual({
      productId,
      accounts: [
        { accountKey: 'a', iban: giro.iban },
        { accountKey: 'b', iban: extraA.iban },
      ],
      depots: [],
    });
  });

  test('refuses a name that is empty after trimming', () => {
    expect(readLiveConfig(listEnv(` =${giro.iban}`), required)).toBe('accountsInvalid');
    expect(readLiveConfig(listEnv(`${entry(giro)}, \t=${extraA.iban}`), optional)).toBe('accountsInvalid');
  });

  test('accepts one and ten entries', () => {
    expect(readLiveConfig(listEnv(entry(giro)), required)).toEqual(validConfig);
    const ten = Array.from({ length: 10 }, (_, index) => ({ accountKey: `account-${index}`, iban: extraIban(index + 100) }));
    expect(readLiveConfig(listEnv(ten.map(entry).join(',')), required)).toEqual({ productId, accounts: ten, depots: [] });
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
    expect(readLiveConfig(validEnv, required)).toEqual({ productId, accounts: [giro], depots: [] });
    expect(readLiveConfig(validEnv, optional)).toEqual({ productId, accounts: [giro], depots: [] });
  });

  test('needs accounts only when asked to', () => {
    const env = { FINANCE_TRACKER_PRODUCT_ID: productId };
    expect(readLiveConfig(env, required)).toBe('accountKeyMissing');
    expect(readLiveConfig(env, optional)).toEqual({ productId, accounts: [], depots: [] });
    expect(readLiveConfig({ ...env, FINANCE_TRACKER_ACCOUNTS: '' }, optional)).toEqual({ productId, accounts: [], depots: [] });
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

describe('readLiveConfig depots', () => {
  test('reads a depot list in its order, trimmed, next to the accounts', () => {
    const list = ` ${depot.depotKey} = ${depot.depotNumber} ,${depotEntry(otherDepot)}`;
    expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_DEPOTS: list }, required)).toEqual({
      ...validConfig,
      depots: [depot, otherDepot],
    });
    expect(readLiveConfig(depotEnv(list), depotOnly)).toEqual({ productId, accounts: [], depots: [depot, otherDepot] });
  });

  test('accepts one and ten entries', () => {
    const ten = Array.from({ length: 10 }, (_, index) => ({ depotKey: `depot-${index}`, depotNumber: String(index + 1) }));
    expect(readLiveConfig(depotEnv(depotEntry(depot)), depotOnly)).toEqual({ productId, accounts: [], depots: [depot] });
    expect(readLiveConfig(depotEnv(ten.map(depotEntry).join(',')), depotOnly)).toEqual({ productId, accounts: [], depots: ten });
  });

  test('needs depots only for the depot command', () => {
    expect(readLiveConfig(validEnv, required)).toEqual(validConfig);
    expect(readLiveConfig({ FINANCE_TRACKER_PRODUCT_ID: productId }, optional)).toEqual({ productId, accounts: [], depots: [] });
    expect(readLiveConfig({ FINANCE_TRACKER_PRODUCT_ID: productId }, depotOnly)).toBe('depotsMissing');
    expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_DEPOTS: '' }, depotOnly)).toBe('depotsMissing');
  });

  test.each([
    ['11 entries', Array.from({ length: 11 }, (_, index) => `depot-${index}=${index + 1}`).join(',')],
    ['a duplicate name', `${depotEntry(depot)},${depot.depotKey}=46`],
    ['a duplicate number', `${depotEntry(depot)},${otherDepot.depotKey}=${depot.depotNumber}`],
    ['a duplicate number after zero padding', `${depotEntry(depot)},${otherDepot.depotKey}=45`],
    ['an entry without =', `${depotEntry(depot)},46`],
    ['an entry without a name', '=46'],
    ['an entry without a number', `${depot.depotKey}=`],
    ['an empty entry', `${depotEntry(depot)},`],
    ['a number of 11 digits', `${depot.depotKey}=12345678901`],
    ['a number with a letter', `${depot.depotKey}=4a`],
    ['a negative number', `${depot.depotKey}=-46`],
    ['a name of only spaces', '   =46'],
    ['a name with a control character', 'a\tb=46'],
    ['a name of 257 characters', `${'k'.repeat(257)}=46`],
    ['two = in one entry', `${depotEntry(depot)}=x`],
  ] as const)('rejects a list with %s for every command', (_name, list) => {
    for (const options of [required, optional, depotOnly]) {
      expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_DEPOTS: list }, options)).toBe('depotsInvalid');
    }
  });

  test('rejects a depot name that an account already uses', () => {
    const clash = `${giro.accountKey}=46`;
    expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_DEPOTS: clash }, required)).toBe('depotsInvalid');
    const listed = { ...listEnv(`${entry(giro)},${entry(extraA)}`), FINANCE_TRACKER_DEPOTS: `${extraA.accountKey}=46` };
    expect(readLiveConfig(listed, depotOnly)).toBe('depotsInvalid');
    expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_DEPOTS: depotEntry(depot) }, depotOnly)).toEqual({
      ...validConfig,
      depots: [depot],
    });
  });

  test('checks the depots after the accounts and before the product ID', () => {
    const invalid = { FINANCE_TRACKER_DEPOTS: 'x' };
    expect(readLiveConfig({ ...listEnv('giro'), ...invalid }, depotOnly)).toBe('accountsInvalid');
    expect(readLiveConfig(invalid, depotOnly)).toBe('depotsInvalid');
    expect(readLiveConfig({ FINANCE_TRACKER_DEPOTS: depotEntry(depot) }, depotOnly)).toBe('productIdMissing');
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
        'databasePasswordMissing',
        'databasePortInvalid',
        'databaseSettingInvalid',
        'databaseUnavailable',
        'depotsInvalid',
        'depotsMissing',
        'ibanInvalid',
        'ibanMissing',
        'importFileUnreadable',
        'loginUnowned',
        'ownerUnknown',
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
    ['depotsInvalid', 'FINANCE_TRACKER_DEPOTS'],
    ['depotsMissing', 'FINANCE_TRACKER_DEPOTS'],
    ['databasePasswordMissing', 'DATABASE_PASSWORD'],
    ['databasePortInvalid', 'DATABASE_PORT'],
    ['databaseSettingInvalid', 'DATABASE_HOST'],
    ['databaseUnavailable', 'DATABASE_HOST'],
    ['sessionKeyMissing', 'FINANCE_TRACKER_SESSION_KEY'],
    ['sessionKeyInvalid', 'FINANCE_TRACKER_SESSION_KEY'],
    ['importFileUnreadable', '--file'],
  ] as const)('%s names %s', (problem, variable) => {
    expect(setupMessages[problem]).toContain(variable);
    expectPrivateOutput(setupMessages[problem], '');
  });

  test('names the depot list problems verbatim', () => {
    expect(setupMessages.depotsInvalid).toBe(
      'FINANCE_TRACKER_DEPOTS must list 1 to 10 entries as name=depot number, separated by commas, with names that no other account or depot uses and different depot numbers of 1 to 10 digits.',
    );
    expect(setupMessages.depotsMissing).toBe(
      'Set FINANCE_TRACKER_DEPOTS to your securities depot as name=depot number first. The ING app shows the depot number with your depot.',
    );
  });

  test('names the owner problems verbatim', () => {
    expect(setupMessages.loginUnowned).toBe(
      'This bank login has no owner yet. Run the command again with --owner=<username> to make that user its owner.',
    );
    expect(setupMessages.ownerUnknown).toBe('--owner must name an existing, enabled user. Nothing was saved.');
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
