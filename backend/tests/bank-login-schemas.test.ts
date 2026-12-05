import { expect, test } from 'bun:test';
import { credentialsBody, loginIdParam, newLoginBody, renameBody } from '../src/http/bank-login-schemas';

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
