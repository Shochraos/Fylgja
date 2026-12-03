import { describe, expect, test } from 'bun:test';
import { checkWindow, type LiveConfig, parseCommand, readLiveConfig, setupMessages } from '../src/live-check/settings';
import { expectPrivateOutput } from './fixtures/canaries';

const validConfig: LiveConfig = { accountKey: 'ing-giro-fixture', iban: 'DE57500105170000000042', productId: 'SYNTHETIC-ING-PRODUCT' };
const validEnv = {
  FINANCE_TRACKER_ACCOUNT_KEY: validConfig.accountKey,
  FINANCE_TRACKER_IBAN: validConfig.iban,
  FINANCE_TRACKER_PRODUCT_ID: validConfig.productId,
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
      'Usage: read --from=YYYY-MM-DD --to=YYYY-MM-DD [--diagnose] | reset-auth [--discard-session] | recover | import --file=PATH',
    );
    expectPrivateOutput(setupMessages.usage, '');
  });

  test('accepts reset-auth and recover', () => {
    expect(parse(['reset-auth'])).toEqual({ kind: 'reset-auth', discardSession: false });
    expect(parse(['recover'])).toEqual({ kind: 'recover' });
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
    expect(readLiveConfig(validEnv)).toEqual(validConfig);
  });

  test('accepts an accountKey of 256 characters and a productId of 25', () => {
    const env = { ...validEnv, FINANCE_TRACKER_ACCOUNT_KEY: 'k'.repeat(256), FINANCE_TRACKER_PRODUCT_ID: 'A'.repeat(25) };
    expect(readLiveConfig(env)).toEqual({ ...validConfig, accountKey: 'k'.repeat(256), productId: 'A'.repeat(25) });
  });

  test.each([
    ['FINANCE_TRACKER_ACCOUNT_KEY', 'accountKeyMissing'],
    ['FINANCE_TRACKER_IBAN', 'ibanMissing'],
    ['FINANCE_TRACKER_PRODUCT_ID', 'productIdMissing'],
  ] as const)('names a missing or empty %s', (variable, problem) => {
    expect(readLiveConfig({ ...validEnv, [variable]: undefined })).toBe(problem);
    expect(readLiveConfig({ ...validEnv, [variable]: '' })).toBe(problem);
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
    ['FINANCE_TRACKER_IBAN', ` ${validConfig.iban}`, 'ibanInvalid'],
    ['FINANCE_TRACKER_PRODUCT_ID', 'a b', 'productIdInvalid'],
    ['FINANCE_TRACKER_PRODUCT_ID', 'A'.repeat(26), 'productIdInvalid'],
  ] as const)('rejects %s=%p', (variable, value, problem) => {
    expect(readLiveConfig({ ...validEnv, [variable]: value })).toBe(problem);
  });

  test('checks the variables in a fixed order', () => {
    expect(readLiveConfig({})).toBe('accountKeyMissing');
    expect(readLiveConfig({ FINANCE_TRACKER_ACCOUNT_KEY: validConfig.accountKey })).toBe('ibanMissing');
    expect(readLiveConfig({ FINANCE_TRACKER_ACCOUNT_KEY: validConfig.accountKey, FINANCE_TRACKER_IBAN: 'x' })).toBe('ibanInvalid');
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

  test.each([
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
    expect(readLiveConfig({ ...validEnv, FINANCE_TRACKER_ACCOUNT_KEY: '   ' })).toBe('accountKeyInvalid');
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
