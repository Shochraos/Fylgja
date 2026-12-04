import { expect, test } from 'bun:test';
import {
  authOptionsResponse,
  healthResponse,
  loginBody,
  newUserBody,
  passwordBody,
  setupStateResponse,
  signedInResponse,
} from '../src/http/auth-schemas';
import { userJson } from '../src/http/user-json';

test('login accepts any field values and leaves them to the domain', () => {
  for (const body of [{ username: 42, password: 'x' }, { username: { a: 1 }, password: null }, {}, { username: 'alice', password: 'pw' }]) {
    const parsed = loginBody.safeParse(body);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ username: body.username, password: body.password });
  }
});

test('new user and password bodies accept any field values', () => {
  expect(newUserBody.safeParse({ username: 7, password: undefined, displayName: 7 }).success).toBe(true);
  expect(newUserBody.safeParse({ username: 'root', password: 'pw', extra: true }).data).toEqual({ username: 'root', password: 'pw' });
  expect(passwordBody.safeParse({ next: 1 }).data).toEqual({ next: 1 });
  expect(newUserBody.safeParse({}).success).toBe(true);
  expect(passwordBody.safeParse({}).success).toBe(true);
});

test('request bodies must be JSON objects', () => {
  for (const schema of [loginBody, newUserBody, passwordBody]) {
    for (const body of [['alice'], 'alice', null, 7, true]) expect(schema.safeParse(body).success).toBe(false);
  }
});

test('response schemas describe the JSON the routes send', () => {
  const user = userJson({
    id: '00000000-0000-4000-8000-000000000001',
    username: 'alice',
    displayName: 'Alice',
    isAdmin: false,
    mustChangePassword: false,
    passwordHash: null,
    disabled: false,
    createdAt: new Date('2026-12-04T10:00:00.000Z'),
  });
  expect(signedInResponse.parse({ user })).toEqual({ user });
  expect(healthResponse.safeParse({ ok: true }).success).toBe(true);
  expect(healthResponse.safeParse({ ok: false }).success).toBe(false);
  expect(setupStateResponse.safeParse({ needed: 'yes' }).success).toBe(false);
  expect(authOptionsResponse.safeParse({ registration: true, oidc: null }).success).toBe(true);
  expect(authOptionsResponse.safeParse({ registration: true, oidc: { label: 'SSO' } }).success).toBe(true);
  expect(authOptionsResponse.safeParse({ registration: true, oidc: { label: 7 } }).success).toBe(false);
});
