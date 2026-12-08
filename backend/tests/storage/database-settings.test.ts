import { expect, test } from 'bun:test';
import { setupMessages } from '../../src/live-check/settings';
import { type DatabaseSettingsProblem, readDatabaseSettings } from '../../src/storage/database-settings';

const password = 'p@ss:/w#%?& rd"\'';

test('only a password gives the defaults', () => {
  expect(readDatabaseSettings({ DATABASE_PASSWORD: password })).toEqual({
    host: 'postgres',
    port: 5432,
    name: 'finance',
    user: 'finance',
    password,
  });
});

test('every setting can be overridden', () => {
  expect(
    readDatabaseSettings({
      DATABASE_HOST: 'db.example.test',
      DATABASE_PORT: '6543',
      DATABASE_NAME: 'ledger',
      DATABASE_USER: 'owner',
      DATABASE_PASSWORD: 'other password',
    }),
  ).toEqual({ host: 'db.example.test', port: 6543, name: 'ledger', user: 'owner', password: 'other password' });
});

test('a missing or empty password is missing', () => {
  expect(readDatabaseSettings({})).toBe('databasePasswordMissing');
  expect(readDatabaseSettings({ DATABASE_PASSWORD: '' })).toBe('databasePasswordMissing');
});

test('the password is returned byte for byte, without trimming', () => {
  const settings = readDatabaseSettings({ DATABASE_PASSWORD: password });
  expect(typeof settings === 'string' ? settings : settings.password).toBe(password);
  const spaced = readDatabaseSettings({ DATABASE_PASSWORD: '  spaced  ' });
  expect(typeof spaced === 'string' ? spaced : spaced.password).toBe('  spaced  ');
});

test.each(['0', '65536', 'abc', ' 5432', '5432 ', '-1', '1.5', '123456'])('port %p is invalid', (port) => {
  expect(readDatabaseSettings({ DATABASE_PASSWORD: password, DATABASE_PORT: port })).toBe('databasePortInvalid');
});

test('ports 1 and 65535 are valid and an empty port is the default', () => {
  const portOf = (text: string) => {
    const settings = readDatabaseSettings({ DATABASE_PASSWORD: password, DATABASE_PORT: text });
    return typeof settings === 'string' ? settings : settings.port;
  };
  expect(portOf('1')).toBe(1);
  expect(portOf('65535')).toBe(65_535);
  expect(portOf('')).toBe(5432);
});

test('empty host, name and user fall back to the defaults', () => {
  expect(readDatabaseSettings({ DATABASE_PASSWORD: password, DATABASE_HOST: '', DATABASE_NAME: '', DATABASE_USER: '' })).toEqual({
    host: 'postgres',
    port: 5432,
    name: 'finance',
    user: 'finance',
    password,
  });
});

test.each([
  ['DATABASE_HOST', 'db\nhost'],
  ['DATABASE_NAME', 'fin\u0000ance'],
  ['DATABASE_USER', 'fin\u007fance'],
  ['DATABASE_USER', 'fin\u0085ance'],
])('a control character in %s is invalid', (name, value) => {
  expect(readDatabaseSettings({ DATABASE_PASSWORD: password, [name]: value })).toBe('databaseSettingInvalid');
});

test('an absolute host is accepted as a socket directory', () => {
  const settings = readDatabaseSettings({ DATABASE_PASSWORD: password, DATABASE_HOST: '/run/postgresql' });
  expect(typeof settings === 'string' ? settings : settings.host).toBe('/run/postgresql');
});

test('no database message contains the password', () => {
  const problems: readonly DatabaseSettingsProblem[] = ['databasePasswordMissing', 'databasePortInvalid', 'databaseSettingInvalid'];
  for (const problem of problems) {
    expect(setupMessages[problem]).not.toContain(password);
    expect(setupMessages[problem]).not.toContain('p@ss');
  }
  expect(setupMessages.databasePasswordMissing).toBe('Set DATABASE_PASSWORD to the database password first.');
  expect(setupMessages.databasePortInvalid).toBe('DATABASE_PORT must be a whole number from 1 to 65535.');
  expect(setupMessages.databaseSettingInvalid).toBe(
    'DATABASE_HOST, DATABASE_NAME and DATABASE_USER must not be empty or contain control characters.',
  );
  expect(setupMessages.databaseUnavailable).toBe(
    'Could not open or migrate the database at DATABASE_HOST. Check that it is running and reachable.',
  );
});
