import { expect, test } from 'bun:test';
import { credentialsBody, loginIdParam, newLoginBody, parseLoginLabel, renameBody } from '../src/http/bank-login-schemas';

test('a label is trimmed and keeps 1 to 100 characters', () => {
  expect(parseLoginLabel('  Giro  ')).toBe('Giro');
  expect(parseLoginLabel('\tGiro\n')).toBe('Giro');
  expect(parseLoginLabel('a')).toBe('a');
  expect(parseLoginLabel('ä'.repeat(100))).toBe('ä'.repeat(100));
  expect(parseLoginLabel('😀'.repeat(100))).toBe('😀'.repeat(100));
  expect(parseLoginLabel(` ${'a'.repeat(100)} `)).toBe('a'.repeat(100));
});

test('a label that is empty, too long, not a string or holds a control character is refused', () => {
  const refused: readonly unknown[] = [
    '',
    '   ',
    'a'.repeat(101),
    '😀'.repeat(101),
    'a\u0000b',
    'a\u0007b',
    'a\nb',
    'a\tb',
    'a\u007fb',
    'a\u009fb',
    42,
    null,
    undefined,
    ['a'],
    { label: 'a' },
  ];
  expect(refused.map(parseLoginLabel)).toEqual(refused.map(() => undefined));
});

test('the login id must be a lowercase GUID', () => {
  const id = crypto.randomUUID();
  expect(loginIdParam.safeParse({ id }).data).toEqual({ id });
  expect(loginIdParam.safeParse({ id: id.toUpperCase() }).success).toBe(false);
  expect(loginIdParam.safeParse({ id: `${id.slice(0, 35)}A` }).success).toBe(false);
  expect(loginIdParam.safeParse({ id: 'not-a-uuid' }).success).toBe(false);
});

test('the request bodies refuse unknown fields', () => {
  const login = { bank: 'ing', label: 'Giro', username: 'user', pin: 'pin' };
  expect(newLoginBody.safeParse(login).success).toBe(true);
  expect(newLoginBody.safeParse({}).success).toBe(true);
  expect(newLoginBody.safeParse({ ...login, extra: 1 }).success).toBe(false);
  expect(credentialsBody.safeParse({ username: 'user', pin: 'pin' }).success).toBe(true);
  expect(credentialsBody.safeParse({ username: 'user', pin: 'pin', label: 'Giro' }).success).toBe(false);
  expect(renameBody.safeParse({ label: 'Giro' }).success).toBe(true);
  expect(renameBody.safeParse({ label: 'Giro', pin: 'pin' }).success).toBe(false);
});
