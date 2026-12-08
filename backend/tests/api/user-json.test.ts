import { expect, test } from 'bun:test';
import type { UserRecord } from '../../src/auth/auth-store';
import { userJson } from '../../src/http/user-json';

const start = new Date('2026-12-04T10:00:00.000Z');

test('userJson exposes the public fields and never the hash', () => {
  const user: UserRecord = {
    id: 'id-1',
    username: 'alice',
    displayName: 'Alice',
    passwordHash: '$argon2id$secret',
    isAdmin: false,
    disabled: false,
    mustChangePassword: true,
    createdAt: start,
    passwordChangedAt: null,
  };
  expect(userJson(user)).toEqual({
    id: 'id-1',
    username: 'alice',
    displayName: 'Alice',
    isAdmin: false,
    mustChangePassword: true,
    hasPassword: true,
    passwordChangedAt: null,
  });
  expect(userJson({ ...user, passwordHash: null }).hasPassword).toBe(false);
});

test('userJson gives the password change date as an ISO string', () => {
  const user: UserRecord = {
    id: 'id-1',
    username: 'alice',
    displayName: 'Alice',
    passwordHash: '$argon2id$secret',
    isAdmin: false,
    disabled: false,
    mustChangePassword: false,
    createdAt: start,
    passwordChangedAt: new Date('2026-12-05T08:30:00.000Z'),
  };
  expect(userJson(user).passwordChangedAt).toBe('2026-12-05T08:30:00.000Z');
});
