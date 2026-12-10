import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { maxConcurrentHashing } from '../../src/auth/hashing-slots';
import { verifyPassword } from '../../src/auth/password-hashing';
import { defaultAppConfig } from '../../src/config/app-config';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { apiServerStart, sessionCookieOf } from '../fixtures/api-server';
import { expectFailure, expectNoSecrets, seedUser } from '../fixtures/auth-users';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const password = 'correct horse battery';

let hashSpy: ReturnType<typeof spyOn<typeof Bun.password, 'hash'>> | undefined;

afterEach(() => {
  hashSpy?.mockRestore();
  hashSpy = undefined;
});

describe.skipIf(!databaseAvailable)('registration', () => {
  const server = sharedServer();
  const register = (body: unknown) => server().post('/api/auth/register', body);
  const openSetting = async () => {
    expect(await server().app.config.update((current) => ({ ...current, registrationOpen: true }))).toBe('saved');
  };
  const open = async () => {
    if ((await server().app.users.findByUsername('root')) === undefined) await seedUser(server().app, 'root', null, true);
    await openSetting();
  };

  beforeEach(async () => {
    expect(await server().app.config.update(() => defaultAppConfig)).toBe('saved');
  });

  async function storedHash(username: string): Promise<string | null> {
    const [row]: { password_hash: string | null }[] = await server().sql`select password_hash from users where username = ${username}`;
    return row?.password_hash ?? null;
  }

  test('registration is closed by default and answers registrationClosed before validating or hashing', async () => {
    expect(await (await server().get('/api/auth/options')).json()).toEqual({ registration: false, oidc: null });
    hashSpy = spyOn(Bun.password, 'hash');
    for (const body of [
      { username: 'carol', password },
      { username: 1, password: 2 },
    ]) {
      await expectFailure(await register(body), 403, 'registrationClosed');
    }
    expect(hashSpy).toHaveBeenCalledTimes(0);
    expect(await server().sql`select username from users`).toEqual([]);
  });

  test('an open registration stays closed until the first admin exists', async () => {
    await openSetting();
    hashSpy = spyOn(Bun.password, 'hash');
    await expectFailure(await register({ username: 'carol', password }), 403, 'registrationClosed');
    expect(hashSpy).toHaveBeenCalledTimes(0);
    expect(await server().sql`select username from users`).toEqual([]);
    expect(await (await server().get('/api/setup')).json()).toEqual({ needed: true });
    expect(await (await server().get('/api/auth/options')).json()).toMatchObject({ registration: false });
  });

  test('a registration beyond the hashing limit is turned away at once without hashing', async () => {
    await open();
    const hash = Bun.password.hash.bind(Bun.password);
    const gate = Promise.withResolvers<void>();
    const spy = spyOn(Bun.password, 'hash').mockImplementation(async (...args: Parameters<typeof hash>) => {
      await gate.promise;
      return hash(...args);
    });
    hashSpy = spy;
    const early: number[] = [];
    const pending = Array.from({ length: maxConcurrentHashing + 1 }, (_, index) => register({ username: `crowd-${index}`, password }));
    for (const answer of pending) answer.then((response) => early.push(response.status));
    for (let attempt = 0; attempt < 300 && (early.length < 1 || spy.mock.calls.length < maxConcurrentHashing); attempt += 1) {
      await Bun.sleep(10);
    }
    const turnedAway = [...early];
    const hashing = spy.mock.calls.length;
    gate.resolve();
    const statuses = (await Promise.all(pending)).map((response) => response.status);
    expect(turnedAway).toEqual([429]);
    expect(hashing).toBe(maxConcurrentHashing);
    expect(statuses.filter((status) => status === 201)).toHaveLength(maxConcurrentHashing);
  });

  test('an open registration creates a signed-in member with a normalised username, a trimmed name and the password as typed', async () => {
    await open();
    const typed = `  ${password}  `;
    const created = await register({ username: ' Carol ', password: typed, displayName: '  Carol C.  ', extra: true });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { user: Record<string, unknown> };
    expect(body.user).toEqual({
      id: expect.any(String),
      username: 'carol',
      displayName: 'Carol C.',
      isAdmin: false,
      mustChangePassword: false,
      hasPassword: true,
      passwordChangedAt: apiServerStart.toISOString(),
    });
    expect(await (await server().get('/api/auth/me', sessionCookieOf(created))).json()).toEqual({
      ...body,
      hasPhoto: false,
      preferences: defaultPreferences,
    });
    expect(await server().sql`select is_admin, disabled_at from users where username = 'carol'`).toEqual([
      { is_admin: false, disabled_at: null },
    ]);
    expect(await verifyPassword(typed, await storedHash('carol'))).toBe(true);
    await expectFailure(await server().post('/api/auth/login', { username: 'carol', password }), 401, 'credentialsRejected');
    expect((await server().post('/api/auth/login', { username: 'carol', password: typed })).status).toBe(200);
    expectNoSecrets(server().texts, password);
  });

  test('the display name defaults to the username and takes up to 100 characters counted as code points', async () => {
    await open();
    const emoji = '😀'.repeat(100);
    const umlauts = 'ä'.repeat(100);
    for (const [username, displayName, expected] of [
      ['dave', undefined, 'dave'],
      ['erin', emoji, emoji],
      ['frank', ` ${umlauts} `, umlauts],
    ] as const) {
      const response = await register({ username, password, displayName });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ user: { username, displayName: expected } });
    }
  });

  test('a taken username answers 409 usernameTaken, whatever its case', async () => {
    await open();
    expect((await register({ username: 'gina', password })).status).toBe(201);
    await expectFailure(
      await register({ username: 'GINA', password: 'another long passphrase', displayName: 'Other' }),
      409,
      'usernameTaken',
    );
    expect(await server().sql`select username, display_name from users where lower(username) = 'gina'`).toEqual([
      { username: 'gina', display_name: 'gina' },
    ]);
    expect(await verifyPassword(password, await storedHash('gina'))).toBe(true);
  });

  test('invalid input answers its reason before hashing and creates no user', async () => {
    await open();
    hashSpy = spyOn(Bun.password, 'hash');
    const answers: string[] = [];
    for (const body of [
      { username: 'ab', password },
      { username: '!', password },
      { username: 7, password },
      { username: 'hank', password: 'short' },
      { username: 'hank' },
      { username: 'hank', password, displayName: '' },
      { username: 'hank', password, displayName: '   ' },
      { username: 'hank', password, displayName: 'ä'.repeat(101) },
      { username: 'hank', password, displayName: null },
      { username: 'hank', password, displayName: 7 },
    ]) {
      const response = await register(body);
      answers.push(`${response.status} ${await response.text()}`);
    }
    expect(answers).toEqual([
      ...Array.from({ length: 3 }, () => '400 {"error":"usernameInvalid"}'),
      ...Array.from({ length: 2 }, () => '400 {"error":"passwordInvalid"}'),
      ...Array.from({ length: 5 }, () => '400 {"error":"displayNameInvalid"}'),
    ]);
    expect(hashSpy).toHaveBeenCalledTimes(0);
    expect(await server().sql`select username from users where username = 'hank'`).toEqual([]);
  });
});
