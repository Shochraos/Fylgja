import { expect } from 'bun:test';
import type { UserRecord } from '../../src/auth/auth-store';
import { hashPassword } from '../../src/auth/password-hashing';
import type { AppContext } from '../../src/http/app-context';
import { type ApiServer, apiServerStart, sessionCookieOf } from './api-server';
import { cookieParts } from './cookie-parts';

const hashes = new Map<string, Promise<string>>();

export function passwordHashOf(password: string): Promise<string> {
  const known = hashes.get(password);
  if (known !== undefined) return known;
  const hashed = hashPassword(password);
  hashes.set(password, hashed);
  return hashed;
}

export async function seedUser(app: AppContext, username: string, password: string | null, isAdmin = false): Promise<UserRecord> {
  const passwordHash = password === null ? null : await passwordHashOf(password);
  const user = await app.users.create({ username, displayName: username, passwordHash, isAdmin }, apiServerStart);
  if (user === 'usernameTaken') throw new Error(`${username} taken`);
  return user;
}

export async function signIn(server: ApiServer, username: string, password: string): Promise<string> {
  const response = await server.post('/api/auth/login', { username, password });
  expect(response.status).toBe(200);
  return sessionCookieOf(response);
}

export async function expectFailure(response: Response, status: number, reason: string, cookie: string | null = null): Promise<void> {
  expect(`${response.status} ${await response.clone().text()}`).toBe(`${status} {"error":"${reason}"}`);
  expect(cookieParts(response.headers.get('set-cookie'))).toEqual(cookieParts(cookie));
}

export function expectNoSecrets(texts: readonly string[], ...secrets: readonly string[]): void {
  expect(texts.length).toBeGreaterThan(0);
  for (const text of texts) {
    for (const secret of ['passwordHash', '$argon2', ...secrets]) expect(text).not.toContain(secret);
  }
}
