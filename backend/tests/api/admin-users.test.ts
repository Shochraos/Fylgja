import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { verifyPassword } from '../../src/auth/password-hashing';
import { isAcceptablePassword } from '../../src/auth/password-policy';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { adminUsersResponse, temporaryPasswordResponse } from '../../src/http/admin-schemas';
import { servedRoutes } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart, type WriteMethod, withServer } from '../fixtures/api-server';
import { expectFailure, seedUser, signIn } from '../fixtures/auth-users';
import { eachTable, heldTables, rowCounts, seedHeldData, withHeldLock } from '../fixtures/held-data';
import { createdAccount, createdBank, type ManualFixture, rowCount, seedEntries } from '../fixtures/manual-data';
import { databaseAvailable } from '../fixtures/test-database';

const password = 'a long enough passphrase';
const start = apiServerStart;
const later = new Date('2026-12-04T11:00:00.000Z');
const missing = '00000000-0000-4000-8000-000000000000';
const perLogin = eachTable(1);

function adminPath(path: string, id: string): string {
  return path.replaceAll(':id', id);
}

async function adminRoutes(): Promise<readonly (readonly [string, string])[]> {
  return (await servedRoutes())
    .map((route) => {
      const [method = '', path = ''] = route.split(' ');
      return [method, path] as const;
    })
    .filter(([, path]) => path.startsWith('/api/admin/'));
}

async function members(
  server: ApiServer,
  admins: Readonly<Record<string, boolean>>,
): Promise<Record<string, { id: string; cookie: string }>> {
  const signedIn: Record<string, { id: string; cookie: string }> = {};
  for (const [name, isAdmin] of Object.entries(admins)) {
    const user = await seedUser(server.app, name, password, isAdmin);
    signedIn[name] = { id: user.id, cookie: await signIn(server, name, password) };
  }
  return signedIn;
}

function remove(server: ApiServer, id: string, cookie: string): Promise<Response> {
  return server.send('DELETE', `/api/admin/users/${id}`, {}, cookie);
}

async function everyRow(sql: SQL): Promise<Record<string, unknown[]>> {
  const rows: Record<string, unknown[]> = {};
  for (const table of [...heldTables, 'users', 'booking_categories', 'bank_login_listing'])
    rows[table] = await sql.unsafe(`select to_jsonb(t)::text as row from ${table} t order by 1`);
  return rows;
}

async function sessionCount(sql: SQL, userId: string): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from sessions where user_id = ${userId}`;
  return row?.n ?? -1;
}

const manualTables = ['manual_banks', 'manual_accounts', 'manual_account_access', 'manual_entries'] as const;

async function manualCounts(sql: SQL): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of manualTables) counts[table] = await rowCount(sql, table);
  return counts;
}

async function manualRowsOf(sql: SQL, userId: string): Promise<Record<string, number>> {
  const [row]: Record<string, number>[] = await sql`
    select
      (select count(*)::int from manual_banks where user_id = ${userId}) as manual_banks,
      (select count(*)::int from manual_account_access where user_id = ${userId}) as manual_account_access,
      (select count(*)::int from manual_accounts a join manual_account_access x on x.account_id = a.id
        where x.user_id = ${userId} and x.role = 'owner') as manual_accounts,
      (select count(*)::int from manual_entries e join manual_account_access x on x.account_id = e.account_id
        where x.user_id = ${userId} and x.role = 'owner') as manual_entries`;
  if (row === undefined) throw new Error('no manual row counts');
  return row;
}

async function seedManualOf(fixture: ManualFixture, userId: string): Promise<string> {
  const account = (bankId: string | null, kind: 'checking' | 'securities' | 'cash') =>
    ({ bankId, displayName: 'Account', kind, currency: 'EUR' }) as const;
  const first = await createdBank(fixture, userId, 'First');
  const second = await createdBank(fixture, userId, 'Second', 2);
  const accountId = await createdAccount(fixture, userId, account(first, 'checking'));
  await createdAccount(fixture, userId, account(second, 'securities'), 3);
  await createdAccount(fixture, userId, account(null, 'cash'), 4);
  await seedEntries(fixture.sql, accountId, 3);
  return accountId;
}

describe.skipIf(!databaseAvailable)('admin users', () => {
  test('every admin route refuses a signed-in non-admin with 403 adminRequired', async () => {
    await withServer(async (server) => {
      const { root, bob } = await members(server, { root: true, bob: false });
      const guarded = await adminRoutes();
      expect(guarded.length).toBeGreaterThanOrEqual(8);
      for (const [method, template] of guarded) {
        for (const id of [root?.id ?? '', 'not-a-uuid']) {
          const path = adminPath(template, id);
          const response =
            method === 'GET' ? await server.get(path, bob?.cookie) : await server.send(method as WriteMethod, path, {}, bob?.cookie);
          expect(`${method} ${path} ${response.status} ${await response.text()}`).toBe(`${method} ${path} 403 {"error":"adminRequired"}`);
        }
      }
      expect(await server.app.users.findById(root?.id ?? '')).toMatchObject({ isAdmin: true, disabled: false });
    });
  });

  test('lists every user with password, identity and disabled flags and never a password hash', async () => {
    await withServer(async (server) => {
      const { root, bob } = await members(server, { root: true, bob: false });
      const carol = await seedUser(server.app, 'carol', null);
      await server.sql`insert into user_identities (user_id, issuer, subject, created_at) values (${carol.id}, 'https://idp.test', 'sub', now())`;
      await server.sql`update users set disabled_at = now() where id = ${carol.id}`;
      const response = await server.get('/api/admin/users', root?.cookie);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain('passwordHash');
      expect(text).not.toContain('argon2');
      const createdAt = start.toISOString();
      const member = { isAdmin: false, disabled: false, hasPassword: true, hasIdentity: false, createdAt };
      const body = JSON.parse(text);
      expect(body).toEqual({
        users: [
          { id: bob?.id, username: 'bob', displayName: 'bob', ...member },
          { id: carol.id, username: 'carol', displayName: 'carol', ...member, disabled: true, hasPassword: false, hasIdentity: true },
          { id: root?.id, username: 'root', displayName: 'root', ...member, isAdmin: true },
        ],
      });
      expect(adminUsersResponse.parse(body)).toEqual(body);
    });
  });

  test('the only active admin cannot be demoted, even by themselves, while one of two may be and loses admin access on the next request', async () => {
    await withServer(async (server) => {
      const { root } = await members(server, { root: true });
      const retired = await seedUser(server.app, 'retired', null, true);
      await server.sql`update users set disabled_at = now() where id = ${retired.id}`;
      const demote = (id: string, admin: boolean) => server.post(`/api/admin/users/${id}/admin`, { admin }, root?.cookie);
      await expectFailure(await demote(root?.id ?? '', false), 403, 'lastAdmin');
      expect(await server.app.users.findById(root?.id ?? '')).toMatchObject({ isAdmin: true });
      const { second } = await members(server, { second: true });
      expect((await server.get('/api/admin/users', second?.cookie)).status).toBe(200);
      expect((await demote(second?.id ?? '', false)).status).toBe(204);
      await expectFailure(await server.get('/api/admin/users', second?.cookie), 403, 'adminRequired');
      expect((await server.get('/api/auth/me', second?.cookie)).status).toBe(200);
      expect((await demote(second?.id ?? '', true)).status).toBe(204);
      expect((await server.get('/api/admin/users', second?.cookie)).status).toBe(200);
      expect((await demote(root?.id ?? '', false)).status).toBe(204);
      await expectFailure(await server.get('/api/admin/users', root?.cookie), 403, 'adminRequired');
      expect(await server.sql`select username from users where is_admin and disabled_at is null`).toEqual([{ username: 'second' }]);
    });
  });

  test('disable ends only the sessions of the user at once and keeps the first disable time, and enable lets them sign in again', async () => {
    let now = start;
    await withServer(
      async (server) => {
        const { root, bob } = await members(server, { root: true, bob: false });
        const bobAgain = await signIn(server, 'bob', password);
        const disable = () => server.post(`/api/admin/users/${bob?.id}/disable`, {}, root?.cookie);
        expect((await disable()).status).toBe(204);
        now = later;
        expect((await disable()).status).toBe(204);
        expect(await server.sql`select disabled_at from users where id = ${bob?.id ?? ''}`).toEqual([{ disabled_at: start }]);
        expect(await sessionCount(server.sql, bob?.id ?? '')).toBe(0);
        expect(await sessionCount(server.sql, root?.id ?? '')).toBe(1);
        for (const cookie of [bob?.cookie, bobAgain]) await expectFailure(await server.get('/api/auth/me', cookie), 401, 'signInRequired');
        await expectFailure(await server.post('/api/auth/login', { username: 'bob', password }), 403, 'accountDisabled');
        expect((await server.post(`/api/admin/users/${bob?.id}/enable`, {}, root?.cookie)).status).toBe(204);
        expect(await server.app.users.findById(bob?.id ?? '')).toMatchObject({ disabled: false });
        await expectFailure(await server.get('/api/auth/me', bob?.cookie), 401, 'signInRequired');
        expect((await server.get('/api/auth/me', await signIn(server, 'bob', password))).status).toBe(200);
      },
      { clock: () => now },
    );
  });

  test('a password reset answers a fresh temporary password once, stores only its hash, ends the sessions and forces a change', async () => {
    let now = start;
    await withServer(
      async (server) => {
        const { root, bob } = await members(server, { root: true, bob: false });
        now = later;
        const response = await server.post(`/api/admin/users/${bob?.id}/password-reset`, {}, root?.cookie);
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(temporaryPasswordResponse.parse(body)).toEqual(body);
        const { temporaryPassword } = body as { temporaryPassword: string };
        expect(temporaryPassword).toMatch(/^[A-Za-z0-9_-]{20}$/);
        expect(isAcceptablePassword(temporaryPassword)).toBe(true);
        const [stored]: { password_hash: string; must_change_password: boolean; password_changed_at: Date }[] = await server.sql`
          select password_hash, must_change_password, password_changed_at from users where id = ${bob?.id ?? ''}`;
        expect(stored?.password_hash).toStartWith('$argon2id$');
        expect(stored?.password_hash).not.toContain(temporaryPassword);
        expect(await verifyPassword(temporaryPassword, stored?.password_hash ?? null)).toBe(true);
        expect(stored).toMatchObject({ must_change_password: true, password_changed_at: later });
        expect(await sessionCount(server.sql, bob?.id ?? '')).toBe(0);
        await expectFailure(await server.get('/api/auth/me', bob?.cookie), 401, 'signInRequired');
        await expectFailure(await server.post('/api/auth/login', { username: 'bob', password }), 401, 'credentialsRejected');
        const fresh = await signIn(server, 'bob', temporaryPassword);
        expect(await (await server.get('/api/auth/me', fresh)).json()).toMatchObject({ user: { mustChangePassword: true } });
        await expectFailure(await server.get('/api/admin/users', fresh), 403, 'passwordChangeRequired');
        expect((await server.post('/api/auth/password', { next: 'bob chose a new one' }, fresh)).status).toBe(204);
        expect(await (await server.get('/api/auth/me', fresh)).json()).toMatchObject({ user: { mustChangePassword: false } });
        const second = await server.post(`/api/admin/users/${bob?.id}/password-reset`, {}, root?.cookie);
        expect(((await second.json()) as { temporaryPassword: string }).temporaryPassword).not.toBe(temporaryPassword);
      },
      { clock: () => now },
    );
  });

  test('an admin may not disable or delete themselves, even through an uppercase id, but may enable themselves', async () => {
    await withServer(async (server) => {
      const { root } = await members(server, { root: true, second: true });
      for (const id of [root?.id ?? '', (root?.id ?? '').toUpperCase()]) {
        await expectFailure(await server.post(`/api/admin/users/${id}/disable`, {}, root?.cookie), 403, 'selfAction');
        await expectFailure(await remove(server, id, root?.cookie ?? ''), 403, 'selfAction');
      }
      expect((await server.post(`/api/admin/users/${root?.id}/enable`, {}, root?.cookie)).status).toBe(204);
      expect(await server.app.users.findById(root?.id ?? '')).toMatchObject({ disabled: false, isAdmin: true });
    });
  });

  test('an unknown or malformed id answers 404 notFound on every route with an id, and a non-boolean admin flag 400', async () => {
    await withServer(async (server) => {
      const { root, bob } = await members(server, { root: true, bob: false });
      const withId = (await adminRoutes()).filter(([, path]) => path.includes(':id'));
      expect(withId.length).toBe(5);
      const answers: string[] = [];
      for (const id of [
        missing,
        missing.toUpperCase().replace('4000', 'ABCD'),
        '00000000-0000-0000-0000-000000000000',
        'not-a-uuid',
        '00000000000040008000000000000000',
        '00000000-0000-4000-8000-00000000000g',
        `%20${missing}`,
      ]) {
        for (const [method, template] of withId) {
          const response = await server.send(method as WriteMethod, adminPath(template, id), { admin: true }, root?.cookie);
          answers.push(`${method} ${template} ${id} ${response.status} ${await response.text()}`);
        }
      }
      expect(answers.filter((answer) => !answer.endsWith(' 404 {"error":"notFound"}'))).toEqual([]);
      for (const body of [{ admin: 'yes' }, {}, { admin: null }, { admin: 1 }, []]) {
        await expectFailure(await server.post(`/api/admin/users/${root?.id}/admin`, body, root?.cookie), 400, 'invalidRequest');
      }
      await expectFailure(await server.post('/api/admin/users/not-a-uuid/admin', { admin: 'yes' }, root?.cookie), 400, 'invalidRequest');
      expect((await server.post(`/api/admin/users/${bob?.id}/admin`, { admin: false, extra: 1 }, root?.cookie)).status).toBe(204);
      expect(await server.sql`select username, is_admin from users order by username`).toEqual([
        { username: 'bob', is_admin: false },
        { username: 'root', is_admin: true },
      ]);
    });
  });

  test('body-less writes need the JSON content type and origin but no body', async () => {
    await withServer(async (server) => {
      const { root, bob } = await members(server, { root: true, bob: false });
      const cookie = root?.cookie ?? '';
      const path = `${server.base}/api/admin/users/${bob?.id}/disable`;
      const plain = await fetch(path, { method: 'POST', headers: { origin: server.origin, 'content-type': 'text/plain', cookie } });
      await expectFailure(plain, 400, 'invalidRequest');
      const foreign = await fetch(path, {
        method: 'POST',
        headers: { origin: 'http://evil.test', 'content-type': 'application/json', cookie },
      });
      await expectFailure(foreign, 403, 'originRejected');
      expect(await server.app.users.findById(bob?.id ?? '')).toMatchObject({ disabled: false });
      const json = { origin: server.origin, 'content-type': 'application/json', cookie };
      expect((await fetch(path, { method: 'POST', headers: json })).status).toBe(204);
      expect(await server.app.users.findById(bob?.id ?? '')).toMatchObject({ disabled: true });
      const enable = await fetch(`${server.base}/api/admin/users/${bob?.id}/enable`, { method: 'POST', body: 'not json', headers: json });
      expect(enable.status).toBe(204);
      const reset = await fetch(`${server.base}/api/admin/users/${bob?.id}/password-reset`, { method: 'POST', headers: json });
      expect(reset.status).toBe(200);
      expect((await fetch(`${server.base}/api/admin/users/${bob?.id}`, { method: 'DELETE', headers: json })).status).toBe(204);
      expect(await server.app.users.findById(bob?.id ?? '')).toBeUndefined();
    });
  });
});

describe.skipIf(!databaseAvailable)('admin user deletion', () => {
  test('delete removes the user, their sessions, logins and everything on them, and keeps the data and access of others', async () => {
    await withServer(async (server) => {
      const { sql } = server;
      const { root, alice, carol } = await members(server, { root: true, alice: false, carol: false });
      await seedHeldData(sql, alice?.id ?? '', 'alice-login');
      const kept = await seedHeldData(sql, root?.id ?? '', 'root-login');
      await sql`insert into account_access (account_id, user_id, role) values (${kept.accountId}, ${alice?.id ?? ''}, 'viewer')`;
      expect(await rowCounts(sql)).toEqual(eachTable(2, { account_access: 3 }));
      expect((await remove(server, alice?.id ?? '', root?.cookie ?? '')).status).toBe(204);
      expect(await rowCounts(sql)).toEqual(perLogin);
      expect(await sql`select login_key, user_id from bank_logins`).toEqual([{ login_key: 'root-login', user_id: root?.id }]);
      expect(await sql`select account_id, user_id from account_access`).toEqual([{ account_id: kept.accountId, user_id: root?.id }]);
      expect(await sessionCount(sql, alice?.id ?? '')).toBe(0);
      expect(await server.app.users.findById(alice?.id ?? '')).toBeUndefined();
      await expectFailure(await server.get('/api/auth/me', alice?.cookie), 401, 'signInRequired');
      await expectFailure(await remove(server, alice?.id ?? '', root?.cookie ?? ''), 404, 'notFound');
      expect((await remove(server, carol?.id ?? '', root?.cookie ?? '')).status).toBe(204);
      expect(await sql`select username from users`).toEqual([{ username: 'root' }]);
      expect((await server.get('/api/auth/me', root?.cookie)).status).toBe(200);
    });
  });

  test('deleting the holder keeps a joint account for its co-owner, detached', async () => {
    await withServer(async (server) => {
      const { sql } = server;
      const { root, alice, bob } = await members(server, { root: true, alice: false, bob: false });
      const joint = await seedHeldData(sql, alice?.id ?? '', 'alice-login');
      await sql`insert into account_access (account_id, user_id, role) values (${joint.accountId}, ${bob?.id ?? ''}, 'owner')`;
      expect((await remove(server, alice?.id ?? '', root?.cookie ?? '')).status).toBe(204);
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: joint.accountId, login_id: null }]);
      expect(await sql`select user_id from account_access`).toEqual([{ user_id: bob?.id }]);
      expect(await rowCounts(sql)).toEqual(
        eachTable(1, { bank_logins: 0, depots: 0, depot_access: 0, depot_statements: 0, depot_holdings: 0 }),
      );
    });
  });

  test('delete through an uppercase id removes a co-owner of a held account and keeps the account, its holder and all of the holder data', async () => {
    await withServer(async (server) => {
      const { sql } = server;
      const { root, alice, bob } = await members(server, { root: true, alice: false, bob: false });
      const joint = await seedHeldData(sql, alice?.id ?? '', 'alice-login');
      await sql`insert into account_access (account_id, user_id, role) values (${joint.accountId}, ${bob?.id ?? ''}, 'owner')`;
      const before = await everyRow(sql);
      expect((await remove(server, (bob?.id ?? '').toUpperCase(), root?.cookie ?? '')).status).toBe(204);
      expect(await server.app.users.findById(bob?.id ?? '')).toBeUndefined();
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: joint.accountId, login_id: joint.loginId }]);
      expect(await sql`select account_id, user_id, role from account_access`).toEqual([
        { account_id: joint.accountId, user_id: alice?.id, role: 'owner' },
      ]);
      expect(await rowCounts(sql)).toEqual(perLogin);
      const after = await everyRow(sql);
      for (const table of Object.keys(before).filter((name) => name !== 'account_access' && name !== 'users')) {
        expect(`${table} ${JSON.stringify(after[table])}`).toBe(`${table} ${JSON.stringify(before[table])}`);
      }
      expect(await sql`select username from users order by username`).toEqual([{ username: 'alice' }, { username: 'root' }]);
    });
  });

  test('delete removes a detached account the user alone owned, also through an uppercase id, and keeps one another user co-owns', async () => {
    await withServer(async (server) => {
      const { sql } = server;
      const { root, alice, bob, carol } = await members(server, { root: true, alice: false, bob: false, carol: false });
      const sole = await seedHeldData(sql, bob?.id ?? '', 'bob-login');
      const joint = await seedHeldData(sql, carol?.id ?? '', 'carol-login');
      await sql`delete from account_access`;
      await sql`
        insert into account_access (account_id, user_id, role)
        values (${sole.accountId}, ${alice?.id ?? ''}, 'owner'), (${joint.accountId}, ${alice?.id ?? ''}, 'owner'),
          (${joint.accountId}, ${bob?.id ?? ''}, 'owner'), (${sole.accountId}, ${carol?.id ?? ''}, 'viewer')`;
      await sql`update accounts set login_id = null`;
      expect((await remove(server, (alice?.id ?? '').toUpperCase(), root?.cookie ?? '')).status).toBe(204);
      expect(await server.app.users.findById(alice?.id ?? '')).toBeUndefined();
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: joint.accountId, login_id: null }]);
      expect(await sql`select account_id, user_id from account_access`).toEqual([{ account_id: joint.accountId, user_id: bob?.id }]);
      expect(await sql`select count(*)::int as n from bookings where account_id = ${sole.accountId}`).toEqual([{ n: 0 }]);
      expect(await sql`select count(*)::int as n from bookings where account_id = ${joint.accountId}`).toEqual([{ n: 1 }]);
      expect(
        await sql`select id from accounts a where not exists (select 1 from account_access x where x.account_id = a.id and x.role = 'owner')`,
      ).toEqual([]);
    });
  });

  test('delete answers 409 syncRunning, deletes nothing and leaves the user disabled while the login, an account or a detached account it would delete is locked', async () => {
    await withServer(async (server) => {
      const { sql } = server;
      const { root, alice, bob } = await members(server, { root: true, alice: false, bob: false });
      const sole = await seedHeldData(sql, bob?.id ?? '', 'bob-login');
      await sql`update account_access set user_id = ${alice?.id ?? ''} where account_id = ${sole.accountId}`;
      await sql`update accounts set login_id = null where id = ${sole.accountId}`;
      const held = await seedHeldData(sql, alice?.id ?? '', 'alice-login');
      const before = await everyRow(sql);
      for (const key of [`fylgja-login:${held.loginKey}`, `fylgja:${held.accountKey}`, `fylgja:${sole.accountKey}`]) {
        await withHeldLock(sql, key, async () => {
          await expectFailure(await remove(server, alice?.id ?? '', root?.cookie ?? ''), 409, 'syncRunning');
        });
        const after = await everyRow(sql);
        for (const table of Object.keys(before).filter((name) => name !== 'users')) expect(after[table]).toEqual(before[table] ?? []);
        expect(await sessionCount(sql, alice?.id ?? '')).toBe(0);
        expect(await server.app.users.findById(alice?.id ?? '')).toMatchObject({ disabled: true });
      }
      expect(await rowCounts(sql)).toEqual(eachTable(2));
      expect((await remove(server, alice?.id ?? '', root?.cookie ?? '')).status).toBe(204);
      expect(await rowCounts(sql)).toEqual(
        eachTable(1, {
          accounts: 0,
          sync_runs: 0,
          bookings: 0,
          pending_bookings: 0,
          balance_snapshots: 0,
          closing_balances: 0,
          sync_state: 0,
          account_access: 0,
        }),
      );
    });
  });

  test('delete answers 409 syncRunning and deletes nothing while this server runs or changes one of the logins', async () => {
    const opened = Promise.withResolvers<void>();
    const transport = () => async () => {
      await opened.promise;
      throw new Error('offline');
    };
    await withServer(
      async (server) => {
        const { root, bob } = await members(server, { root: true, bob: false });
        const first = await seedHeldData(server.sql, bob?.id ?? '', 'bob-login');
        const second = await seedHeldData(server.sql, bob?.id ?? '', 'bob-second');
        expect(await server.app.bankCredentials.save(second.loginId, { username: fakeIng.userId, pin: fakeIng.pin }, new Date())).toBe(
          'saved',
        );
        const held = Promise.withResolvers<void>();
        const change = server.app.runner.exclusive(first.loginId, () => held.promise);
        await expectFailure(await remove(server, bob?.id ?? '', root?.cookie ?? ''), 409, 'syncRunning');
        held.resolve();
        await change;
        expect(server.app.runner.start(second.loginId, 'listing')).toBe('started');
        await expectFailure(await remove(server, bob?.id ?? '', root?.cookie ?? ''), 409, 'syncRunning');
        opened.resolve();
        await server.app.runner.settle(10_000);
        expect(await rowCounts(server.sql)).toMatchObject({ bank_logins: 2, accounts: 2, depots: 2, bookings: 2 });
        expect(await server.app.users.findById(bob?.id ?? '')).toBeDefined();
        expect((await remove(server, bob?.id ?? '', root?.cookie ?? '')).status).toBe(204);
      },
      { bankTransport: transport, config: { productId: fakeIng.productId } },
    );
  });

  test('delete succeeds despite an interrupted journal and an open sync run when no lock is held', async () => {
    await withServer(async (server) => {
      const { root, bob } = await members(server, { root: true, bob: false });
      const held = await seedHeldData(server.sql, bob?.id ?? '', 'bob-login');
      await server.sql`update bank_logins set run_started_at = now() where id = ${held.loginId}`;
      await server.sql`
        insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${held.accountId}, now(), '2026-02-01', '2026-02-28')`;
      expect((await remove(server, bob?.id ?? '', root?.cookie ?? '')).status).toBe(204);
      expect(await rowCounts(server.sql)).toEqual(eachTable(0));
    });
  });

  test('delete removes the manual banks, accounts, access rows and entries of the user and keeps those of others, but keeps them all while a sync runs', async () => {
    await withServer(async (server) => {
      const { sql } = server;
      const { root, alice, bob } = await members(server, { root: true, alice: false, bob: false });
      const fixture = { database: server.app.settings.database, db: server.app.db, sql, alice: alice?.id ?? '', bob: bob?.id ?? '' };
      await seedManualOf(fixture, fixture.alice);
      const kept = await seedManualOf(fixture, fixture.bob);
      await sql`insert into manual_account_access (account_id, user_id, role) values (${kept}, ${fixture.alice}, 'viewer')`;
      const bobRows = await manualRowsOf(sql, fixture.bob);
      const all = { manual_banks: 4, manual_accounts: 6, manual_account_access: 7, manual_entries: 6 };
      expect(await manualCounts(sql)).toEqual(all);
      const held = await seedHeldData(sql, fixture.alice, 'alice-login');
      await withHeldLock(sql, `fylgja-login:${held.loginKey}`, async () => {
        await expectFailure(await remove(server, fixture.alice, root?.cookie ?? ''), 409, 'syncRunning');
      });
      expect(await manualCounts(sql)).toEqual(all);
      expect(await manualRowsOf(sql, fixture.alice)).toEqual({
        manual_banks: 2,
        manual_accounts: 3,
        manual_account_access: 4,
        manual_entries: 3,
      });
      expect((await remove(server, fixture.alice, root?.cookie ?? '')).status).toBe(204);
      expect(await manualRowsOf(sql, fixture.alice)).toEqual({
        manual_banks: 0,
        manual_accounts: 0,
        manual_account_access: 0,
        manual_entries: 0,
      });
      expect(await manualRowsOf(sql, fixture.bob)).toEqual(bobRows);
      expect(await manualCounts(sql)).toEqual({ manual_banks: 2, manual_accounts: 3, manual_account_access: 3, manual_entries: 3 });
    });
  });
});
