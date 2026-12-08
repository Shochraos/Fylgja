import { expect, test } from 'bun:test';
import { databaseSettingsFromUrl } from '../../scripts/support/database-url';

test('reads every part of a TCP URL', () => {
  expect(databaseSettingsFromUrl('postgres://owner:p%40ss%3Aword@db.example.test:6543/ledger')).toEqual({
    host: 'db.example.test',
    port: 6543,
    name: 'ledger',
    user: 'owner',
    password: 'p@ss:word',
  });
});

test('a host query parameter names the socket directory', () => {
  expect(databaseSettingsFromUrl(`postgres://postgres@localhost/postgres?host=${encodeURIComponent('/tmp/ft pg')}`)).toEqual({
    host: '/tmp/ft pg',
    port: 5432,
    name: 'postgres',
    user: 'postgres',
    password: 'unused',
  });
});

test('a missing password becomes a non-empty dummy password', () => {
  const settings = databaseSettingsFromUrl('postgres://postgres@127.0.0.1:5432/postgres');
  expect(settings.password).toBe('unused');
  expect(settings.port).toBe(5432);
});

test.each([
  ['postgres://127.0.0.1:5432/postgres', 'user'],
  ['postgres://postgres@127.0.0.1:5432/', 'database name'],
  ['postgres://postgres@127.0.0.1:5432', 'database name'],
])('%s is refused for its missing %s', (url, part) => {
  expect(() => databaseSettingsFromUrl(url)).toThrow(`The test database URL has no ${part}.`);
});
