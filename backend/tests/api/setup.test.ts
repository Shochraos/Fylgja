import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { SQL } from 'bun';
import { maxConcurrentHashing } from '../../src/auth/hashing-slots';
import { verifyPassword } from '../../src/auth/password-hashing';
import { setupStateResponse } from '../../src/http/setup-schemas';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { apiServerStart, sessionCookieOf, withServer } from '../fixtures/api-server';
import { expectFailure, expectNoSecrets, seedUser } from '../fixtures/auth-users';
import { databaseAvailable } from '../fixtures/test-database';

const password = 'correct horse battery';

let hashSpy: ReturnType<typeof spyOn<typeof Bun.password, 'hash'>> | undefined;

afterEach(() => {
  hashSpy?.mockRestore();
  hashSpy = undefined;
});

async function seedId(rows: Promise<{ id: string }[]>): Promise<string> {
  const [row] = await rows;
  if (!row) throw new Error('no row');
  return row.id;
}

function seedLogin(sql: SQL, loginKey: string, userId: string | null): Promise<string> {
  return seedId(
    sql`insert into bank_logins (login_key, bank_code, updated_at, user_id) values (${loginKey}, '50010517', now(), ${userId}) returning id`,
  );
}

function seedAccount(sql: SQL, accountKey: string, loginId: string): Promise<string> {
  return seedId(sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values (${accountKey}, '50010517', 'DE02500105170000000000', 'EUR', now(), ${loginId}) returning id`);
}

function seedDepot(sql: SQL, depotKey: string, loginId: string): Promise<string> {
  return seedId(sql`
    insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
    values (${depotKey}, '50010517', '0000000045', now(), ${loginId}) returning id`);
}

async function seedOwnedData(sql: SQL): Promise<string> {
  const former = await seedId(
    sql`insert into users (username, display_name, created_at, updated_at) values ('former', 'former', now(), now()) returning id`,
  );
  const held = await seedLogin(sql, 'held-login', former);
  const free = await seedLogin(sql, 'free-login', null);
  const ownedAccount = await seedAccount(sql, 'owned-account', held);
  await seedAccount(sql, 'free-account', free);
  await seedAccount(sql, 'free-account-on-held-login', held);
  const ownedDepot = await seedDepot(sql, 'owned-depot', held);
  await seedDepot(sql, 'free-depot', free);
  await sql`insert into account_access (account_id, user_id, role) values (${ownedAccount}, ${former}, 'owner')`;
  await sql`insert into depot_access (depot_id, user_id, role) values (${ownedDepot}, ${former}, 'owner')`;
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`delete from users where id = ${former}`;
  });
  return former;
}

async function setupState(get: (path: string) => Promise<Response>): Promise<unknown> {
  const body = await (await get('/api/setup')).json();
  expect(setupStateResponse.parse(body)).toEqual(body);
  return body;
}

describe.skipIf(!databaseAvailable)('setup', () => {
  test('setup creates the first admin with a hashed password, signs in, adopts the unowned data and then closes', async () => {
    await withServer(async ({ sql, get, post, texts }) => {
      const former = await seedOwnedData(sql);
      expect(await setupState(get)).toEqual({ needed: true });
      const created = await post('/api/setup', { username: ' Root ', password, displayName: '  The Admin  ' });
      expect(created.status).toBe(201);
      const body = (await created.json()) as { user: Record<string, unknown> };
      expect(body.user).toEqual({
        id: expect.any(String),
        username: 'root',
        displayName: 'The Admin',
        isAdmin: true,
        mustChangePassword: false,
        hasPassword: true,
        passwordChangedAt: apiServerStart.toISOString(),
      });
      const admin = String(body.user.id);
      const cookie = sessionCookieOf(created);
      expect(cookie).toMatch(/^ft_session=[A-Za-z0-9_-]{43}$/);
      const me = await get('/api/auth/me', cookie);
      expect(me.status).toBe(200);
      expect(await me.json()).toEqual({ user: body.user, hasPhoto: false, preferences: defaultPreferences });
      const [stored]: { password_hash: string; created_at: Date; disabled_at: Date | null }[] = await sql`
        select password_hash, created_at, disabled_at from users where id = ${admin}`;
      expect(stored?.password_hash).not.toBe(password);
      expect(await verifyPassword(password, stored?.password_hash ?? null)).toBe(true);
      expect(stored).toMatchObject({ created_at: apiServerStart, disabled_at: null });
      expect(
        await sql`select a.account_key as key, x.user_id, x.role from account_access x join accounts a on a.id = x.account_id order by a.account_key`,
      ).toEqual([
        { key: 'free-account', user_id: admin, role: 'owner' },
        { key: 'free-account-on-held-login', user_id: admin, role: 'owner' },
        { key: 'owned-account', user_id: former, role: 'owner' },
      ]);
      expect(
        await sql`select d.depot_key as key, x.user_id, x.role from depot_access x join depots d on d.id = x.depot_id order by d.depot_key`,
      ).toEqual([
        { key: 'free-depot', user_id: admin, role: 'owner' },
        { key: 'owned-depot', user_id: former, role: 'owner' },
      ]);
      expect(await sql`select login_key as key, user_id from bank_logins order by login_key`).toEqual([
        { key: 'free-login', user_id: admin },
        { key: 'held-login', user_id: former },
      ]);
      expect(await setupState(get)).toEqual({ needed: false });
      await expectFailure(await post('/api/setup', { username: 'other', password }), 403, 'setupClosed');
      expectNoSecrets(texts, password);
    });
  });

  test('a setup beyond the hashing limit is turned away at once without hashing', async () => {
    await withServer(async ({ post }) => {
      const hash = Bun.password.hash.bind(Bun.password);
      const gate = Promise.withResolvers<void>();
      const spy = spyOn(Bun.password, 'hash').mockImplementation(async (...args: Parameters<typeof hash>) => {
        await gate.promise;
        return hash(...args);
      });
      hashSpy = spy;
      const early: number[] = [];
      const pending = Array.from({ length: maxConcurrentHashing + 1 }, (_, index) =>
        post('/api/setup', { username: `admin-${index}`, password }),
      );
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
      expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    });
  });

  test('as many setups as may hash at once create exactly one admin, named after its username', async () => {
    await withServer(async ({ sql, post }) => {
      const responses = await Promise.all(
        Array.from({ length: maxConcurrentHashing }, (_, index) => post('/api/setup', { username: `admin-${index}`, password })),
      );
      const created = responses.filter((response) => response.status === 201);
      expect(created).toHaveLength(1);
      for (const response of responses.filter((answer) => answer.status !== 201)) await expectFailure(response, 403, 'setupClosed');
      const [winner] = created;
      if (winner === undefined) throw new Error('no admin created');
      const { user } = (await winner.json()) as { user: { username: string; displayName: string } };
      expect(user.displayName).toBe(user.username);
      expect(await sql`select username, display_name, is_admin from users`).toEqual([
        { username: user.username, display_name: user.username, is_admin: true },
      ]);
    });
  });

  test('invalid setup input fails with the matching reason before hashing and keeps setup open', async () => {
    await withServer(async ({ app, base, origin, get, post }) => {
      hashSpy = spyOn(Bun.password, 'hash');
      for (const [body, reason] of [
        [{ username: 'x', password }, 'usernameInvalid'],
        [{ username: 'ab', password }, 'usernameInvalid'],
        [{ username: 'root', password: 'short' }, 'passwordInvalid'],
        [{ username: 'root', password, displayName: 7 }, 'displayNameInvalid'],
        [{ username: 'root', password, displayName: null }, 'displayNameInvalid'],
        [['root'], 'invalidRequest'],
        [null, 'invalidRequest'],
      ] as const) {
        await expectFailure(await post('/api/setup', body), 400, reason);
      }
      const notJson = await fetch(`${base}/api/setup`, {
        method: 'POST',
        body: 'username=root',
        headers: { origin, 'content-type': 'application/json' },
      });
      await expectFailure(notJson, 400, 'invalidRequest');
      expect(hashSpy).toHaveBeenCalledTimes(0);
      expect(await setupState(get)).toEqual({ needed: true });
      expect(await app.users.findByUsername('root')).toBeUndefined();
    });
  });

  test('an instance whose only user is no admin is set up: setupClosed comes before validating or hashing', async () => {
    await withServer(async ({ app, sql, get, post }) => {
      await seedUser(app, 'someone', null);
      expect(await setupState(get)).toEqual({ needed: false });
      hashSpy = spyOn(Bun.password, 'hash');
      for (const body of [{ username: 'x', password: 'short' }, { username: 'root', password }, {}]) {
        await expectFailure(await post('/api/setup', body), 403, 'setupClosed');
      }
      expect(hashSpy).toHaveBeenCalledTimes(0);
      expect(await sql`select username, is_admin from users`).toEqual([{ username: 'someone', is_admin: false }]);
    });
  });
});
