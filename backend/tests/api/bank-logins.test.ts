import { describe, expect, spyOn, test } from 'bun:test';
import { z } from 'zod';
import { defaultAutomaticSync } from '../../src/banking/automatic-sync';
import { fakeIng, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { ingWebSignInRule } from '../../src/banking/fints/ing-web-sign-in';
import { maxLoginsPerUser } from '../../src/banking/login-limits';
import { runResults } from '../../src/banking/run-summary';
import { sealText } from '../../src/crypto/sealed-text';
import { createBankLoginRoutes } from '../../src/http/bank-login-routes';
import { loginIdParam, loginResponse, lowercaseGuid } from '../../src/http/bank-login-schemas';
import { credentialsAssociatedData, PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresScheduledLogins } from '../../src/storage/postgres-scheduled-logins';
import { routeKeys, servedRoutes, withOfflineContext } from '../fixtures/api-routes';
import {
  type BankHarness,
  createdLogin,
  earlier,
  expectFailure,
  type LoginBody,
  loginOf,
  loginsOf,
  type Method,
  member,
  missingId,
  newCredentials,
  newLogin,
  now,
  numbered,
  otherCredentials,
  session,
  storedUsername,
  withBankHarness,
} from '../fixtures/bank-login-api';
import { eachTable, rowCounts, seedHeldData } from '../fixtures/held-data';
import { newKey } from '../fixtures/postgres-store';
import { databaseAvailable } from '../fixtures/test-database';

const ing = '50010517';
const dueAt = new Date(fakeNow().getTime() + ingWebSignInRule.intervalDays * 86_400_000).toISOString();

const loginRoutes: readonly (readonly [Method, string, unknown])[] = [
  ['GET', '', undefined],
  ['PATCH', '', { label: 'Renamed' }],
  ['PUT', '/credentials', otherCredentials],
  ['DELETE', '', undefined],
  ['POST', '/listing', undefined],
  ['POST', '/sync', undefined],
  ['POST', '/recover', undefined],
  ['POST', '/web-sign-in', undefined],
  ['GET', '/listing', undefined],
  ['POST', '/accounts', { iban: fakeIng.iban, displayName: 'Giro' }],
  ['POST', '/depots', { depotNumber: '0000000045', displayName: 'Depot' }],
];

const writeRoutes = loginRoutes.filter(([method]) => method !== 'GET');

async function loginCount(harness: BankHarness): Promise<number> {
  const [row]: { n: number }[] = await harness.server.sql`select count(*)::int as n from bank_logins`;
  return row?.n ?? -1;
}

async function ciphertextOf(harness: BankHarness, id: string): Promise<Uint8Array | null> {
  const [row]: { sealed: Uint8Array | null }[] = await harness.server
    .sql`select credentials_ciphertext as sealed from bank_logins where id = ${id}`;
  return row?.sealed ?? null;
}

async function setCiphertext(harness: BankHarness, id: string, sealed: Uint8Array | null): Promise<void> {
  await harness.server.sql`update bank_logins set credentials_ciphertext = ${sealed} where id = ${id}`;
}

async function sealedWithOtherKey(harness: BankHarness, id: string, credentials = { username: fakeIng.userId, pin: fakeIng.pin }) {
  const rotated = new PostgresBankCredentials(harness.server.app.db, await newKey());
  expect(await rotated.save(id, credentials, fakeNow())).toBe('saved');
}

async function sessionOf(harness: BankHarness, id: string): Promise<unknown> {
  const [row]: { session: Uint8Array | null }[] = await harness.server
    .sql`select session_ciphertext as session from bank_logins where id = ${id}`;
  return row?.session ?? null;
}

async function insertLogin(harness: BankHarness, input: { userId?: string | null; bankCode?: string; loginKey?: string }) {
  const id = crypto.randomUUID();
  const { userId = null, bankCode = ing, loginKey = id } = input;
  await harness.server.sql`
    insert into bank_logins (id, login_key, bank_code, auth_halted, updated_at, user_id)
    values (${id}, ${loginKey}, ${bankCode}, true, now(), ${userId})`;
  return id;
}

async function seedListing(harness: BankHarness, loginId: string): Promise<void> {
  await harness.server.sql`
    insert into bank_login_listing (login_id, position, entry_kind, iban, currency, bank_kind, supported, listed_at)
    values (${loginId}, 1, 'account', 'DE02500105170000000000', 'EUR', 'checking', true, now())`;
}

test('serves the bank login routes', async () => {
  const routes = [
    'GET /',
    'POST /',
    'GET /:id',
    'PATCH /:id',
    'PUT /:id/credentials',
    'DELETE /:id',
    'POST /:id/listing',
    'POST /:id/sync',
    'POST /:id/recover',
    'POST /:id/web-sign-in',
    'GET /:id/listing',
    'POST /:id/accounts',
    'POST /:id/depots',
  ];
  expect(await withOfflineContext((context) => routeKeys(createBankLoginRoutes(context)))).toEqual(routes);
  expect((await servedRoutes()).filter((route) => route.includes(' /api/bank-logins'))).toEqual(
    routes.map((route) => route.replace(' /', ' /api/bank-logins/').replace(/\/$/, '')),
  );
});

test('the API description admits lowercase login ids only and closes the run kinds, run results and account kinds', () => {
  const id = crypto.randomUUID();
  expect(loginIdParam.safeParse({ id }).data).toEqual({ id });
  for (const bad of [id.toUpperCase(), `${id.slice(0, 35)}A`, 'not-a-uuid'])
    expect(loginIdParam.safeParse({ id: bad }).success).toBe(false);
  const param = z.toJSONSchema(loginIdParam) as unknown as { properties: { id: { pattern?: string } } };
  expect(param.properties.id.pattern).toBe(lowercaseGuid.source);
  expect(new RegExp(lowercaseGuid.source).test(id.toUpperCase())).toBe(false);
  expect(new Set(runResults).size).toBe(10);
  const schema = z.toJSONSchema(loginResponse) as unknown as {
    properties: {
      lastRun: { anyOf: { properties?: Record<string, { enum?: unknown[]; anyOf?: { enum?: unknown[] }[] }> }[] };
      accounts: { items: { properties: { kind: { anyOf: { enum?: unknown[] }[] } } } };
    };
  };
  const lastRun = schema.properties.lastRun.anyOf.find((option) => option.properties !== undefined)?.properties ?? {};
  expect(lastRun.kind?.enum).toEqual(['listing', 'sync']);
  expect(lastRun.result?.anyOf?.find((option) => option.enum !== undefined)?.enum).toEqual([...runResults]);
  expect(schema.properties.accounts.items.properties.kind.anyOf.find((option) => option.enum !== undefined)?.enum).toEqual([
    'checking',
    'savings',
    'creditCard',
  ]);
});

describe.skipIf(!databaseAvailable)('bank logins', () => {
  test('a new login is created with a trimmed label and sealed credentials, and listed oldest first to its holder only', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const login = await createdLogin(harness, alice.cookie, { ...newLogin, label: '  Giro login  ' });
      expect(login).toEqual({
        id: login.id,
        bank: 'ing',
        label: 'Giro login',
        credentials: 'stored',
        authHalted: false,
        approvalNeededSince: null,
        webSignIn: { confirmedAt: now, dueAt, status: 'ok' },
        interrupted: false,
        run: null,
        lastRun: null,
        accounts: [],
        depots: [],
        sync: { enabled: false, time: '06:00' },
      });
      expect<unknown>(loginResponse.parse(login)).toEqual(login);
      expect(
        await harness.server.sql`
          select login_key, bank_code, label, user_id, web_sign_in_confirmed_at as confirmed, updated_at as updated
          from bank_logins where id = ${login.id}`,
      ).toEqual([
        { login_key: login.id, bank_code: ing, label: 'Giro login', user_id: alice.id, confirmed: fakeNow(), updated: fakeNow() },
      ]);
      expect(await storedUsername(harness, login.id)).toBe(fakeIng.userId);
      const stored = Buffer.from((await ciphertextOf(harness, login.id)) ?? new Uint8Array());
      expect(stored.length).toBeGreaterThan(0);
      for (const encoding of ['latin1', 'utf8', 'hex', 'base64'] as const) {
        const text = stored.toString(encoding);
        expect(text).not.toContain(fakeIng.pin);
        expect(text).not.toContain(fakeIng.userId);
      }
      const second = await createdLogin(harness, alice.cookie, { ...newLogin, label: 'Hauptbank', ...otherCredentials });
      const third = await createdLogin(harness, alice.cookie, { ...newLogin, label: 'Aaa', ...newCredentials });
      const bobs = await createdLogin(harness, bob.cookie);
      await harness.server.sql`update bank_logins set created_at = '2026-01-01T00:00:00Z' where id = ${third.id}`;
      await harness.server.sql`update bank_logins set created_at = '2026-01-02T00:00:00Z' where id = ${login.id}`;
      await harness.server.sql`update bank_logins set created_at = '2026-01-03T00:00:00Z' where id = ${second.id}`;
      expect((await loginsOf(harness, alice.cookie)).map((entry) => [entry.id, entry.label])).toEqual([
        [third.id, 'Aaa'],
        [login.id, 'Giro login'],
        [second.id, 'Hauptbank'],
      ]);
      expect(await loginsOf(harness, bob.cookie)).toEqual([bobs]);
      expect(await loginsOf(harness, (await member(harness, 'carol')).cookie)).toEqual([]);
    });
  });

  test('stored credentials open only with the session key and for the login they were sealed for, and show as unreadable otherwise', async () => {
    await withBankHarness(async (harness) => {
      const { app } = harness.server;
      const alice = await member(harness, 'alice');
      const first = await createdLogin(harness, alice.cookie);
      const second = await createdLogin(harness, alice.cookie, { ...newLogin, ...otherCredentials });
      await setCiphertext(harness, second.id, await ciphertextOf(harness, first.id));
      expect(await app.bankCredentials.open(second.id)).toEqual({ kind: 'unreadable' });
      expect((await loginOf(harness, second.id, alice.cookie)).credentials).toBe('unreadable');
      expect(await app.bankCredentials.open(first.id)).toEqual({
        kind: 'opened',
        credentials: { username: fakeIng.userId, pin: fakeIng.pin },
      });
      await sealedWithOtherKey(harness, first.id);
      expect(await app.bankCredentials.open(first.id)).toEqual({ kind: 'unreadable' });
      expect((await loginOf(harness, first.id, alice.cookie)).credentials).toBe('unreadable');
      const malformed = [
        JSON.stringify({ username: fakeIng.userId, pin: fakeIng.pin }),
        JSON.stringify([fakeIng.userId]),
        JSON.stringify([fakeIng.userId, fakeIng.pin, fakeIng.pin]),
        JSON.stringify([fakeIng.userId, 1234]),
        JSON.stringify([' ', fakeIng.pin]),
        'not json',
      ];
      for (const text of malformed) {
        await setCiphertext(harness, second.id, await sealText(app.sessionKey, credentialsAssociatedData(second.id), text));
        expect(await app.bankCredentials.open(second.id)).toEqual({ kind: 'unreadable' });
        expect(await app.bankCredentials.state(second.id)).toBe('unreadable');
      }
      expect((await loginOf(harness, second.id, alice.cookie)).credentials).toBe('unreadable');
    });
  });

  test('a login row without stored credentials shows to its holder labelled ING, halted and with credentials missing', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const id = await insertLogin(harness, { userId: alice.id, loginKey: ing });
      expect(await loginsOf(harness, alice.cookie)).toEqual([
        {
          id,
          bank: 'ing',
          label: 'ING',
          credentials: 'missing',
          authHalted: true,
          approvalNeededSince: null,
          webSignIn: { confirmedAt: null, dueAt: null, status: 'unknown' },
          interrupted: false,
          run: null,
          lastRun: null,
          accounts: [],
          depots: [],
          sync: { enabled: false, time: '06:00' },
        },
      ]);
      expect(await harness.server.app.bankCredentials.open(id)).toEqual({ kind: 'missing' });
      expect(await harness.server.app.bankCredentials.open(missingId)).toEqual({ kind: 'missing' });
      expect(await harness.server.app.bankCredentials.state(missingId)).toBe('missing');
    });
  });

  test('create refuses another bank, a bad label and bad credentials without echoing them, and accepts credentials at their limits', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const answers: string[] = [];
      const attempt = async (body: unknown) => {
        const response = await harness.call('POST', '/api/bank-logins', cookie, body);
        answers.push(`${response.status} ${await response.text()}`);
      };
      for (const bank of [undefined, 'dkb', 'ING', 1]) await attempt({ ...newLogin, bank });
      for (const label of [undefined, '', '   ', 'a'.repeat(101), 'a\u0007b', 5]) await attempt({ ...newLogin, label });
      const badCredentials: readonly Record<string, unknown>[] = [
        { username: '', pin: fakeIng.pin },
        { username: fakeIng.userId, pin: '' },
        { username: '   ', pin: fakeIng.pin },
        { username: fakeIng.userId, pin: '   ' },
        { username: 'x'.repeat(31), pin: fakeIng.pin },
        { username: fakeIng.userId, pin: 'p'.repeat(129) },
        { username: fakeIng.userId, pin: `${fakeIng.pin}\n` },
        { username: fakeIng.userId, pin: `${fakeIng.pin}\u0007` },
        { username: `${fakeIng.userId}\u0001`, pin: fakeIng.pin },
        { username: fakeIng.userId, pin: '€uro' },
        { username: fakeIng.userId },
        { pin: fakeIng.pin },
        { username: 7, pin: fakeIng.pin },
        { username: [fakeIng.userId], pin: fakeIng.pin },
        { username: null, pin: fakeIng.pin },
      ];
      for (const credentials of badCredentials) await attempt({ bank: 'ing', label: 'Giro', ...credentials });
      await attempt({ ...newLogin, extra: fakeIng.pin });
      await attempt({ ...newLogin, bank: 'dkb', label: '' });
      await attempt({ ...newLogin, label: '', pin: '' });
      expect(answers).toEqual([
        ...Array(4).fill('400 {"error":"bankUnsupported"}'),
        ...Array(6).fill('400 {"error":"labelInvalid"}'),
        ...Array(badCredentials.length).fill('400 {"error":"credentialsInvalid"}'),
        '400 {"error":"invalidRequest"}',
        '400 {"error":"bankUnsupported"}',
        '400 {"error":"labelInvalid"}',
      ]);
      const array = await harness.raw('/api/bank-logins', {
        method: 'POST',
        headers: { origin: harness.server.origin, 'content-type': 'application/json', cookie },
        body: '[]',
      });
      await expectFailure(array, 400, 'invalidRequest');
      expect(await loginCount(harness)).toBe(0);
      const accepted = [
        { username: 'a', pin: 'b' },
        { username: 'u'.repeat(30), pin: fakeIng.pin },
        { username: fakeIng.userId, pin: 'p'.repeat(128) },
        { username: 'Jürgen Müller', pin: 'a b' },
      ];
      for (const credentials of accepted) {
        const login = await createdLogin(harness, cookie, { ...newLogin, ...credentials });
        expect(await harness.server.app.bankCredentials.open(login.id)).toEqual({ kind: 'opened', credentials });
      }
    });
  });

  test('a member holds at most twenty bank logins, counted per member and also when several are added at once', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const numbered = (index: number) => ({ ...newLogin, username: `limit-user-${index}` });
      const add = (index: number) => harness.call('POST', '/api/bank-logins', alice.cookie, numbered(index));
      for (let index = 0; index < maxLoginsPerUser - 1; index += 1) await createdLogin(harness, alice.cookie, numbered(index));
      const together = await Promise.all([20, 21, 22, 23].map(add));
      expect(together.map((response) => response.status).sort()).toEqual([201, 409, 409, 409]);
      await expectFailure(await add(24), 409, 'loginLimitReached');
      const held = await loginsOf(harness, alice.cookie);
      expect(held).toHaveLength(maxLoginsPerUser);
      await createdLogin(harness, bob.cookie, numbered(0));
      expect((await harness.call('DELETE', `/api/bank-logins/${held[0]?.id}`, alice.cookie)).status).toBe(204);
      await createdLogin(harness, alice.cookie, numbered(25));
    });
  });

  test('a bank username is unique per holder and bank, also against a login whose credentials no longer open', async () => {
    await withBankHarness(async (harness) => {
      const { app } = harness.server;
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const first = await createdLogin(harness, alice.cookie);
      await expectFailure(
        await harness.call('POST', '/api/bank-logins', alice.cookie, { ...newLogin, pin: 'another-pin' }),
        409,
        'loginDuplicate',
      );
      const second = await createdLogin(harness, alice.cookie, { ...newLogin, ...otherCredentials });
      await harness.server.sql`update bank_logins set auth_halted = true, session_ciphertext = ${session} where id = ${second.id}`;
      const before = await harness.server.sql`select * from bank_logins where id = ${second.id}`;
      await expectFailure(
        await harness.call('PUT', `/api/bank-logins/${second.id}/credentials`, alice.cookie, { username: fakeIng.userId, pin: 'x' }),
        409,
        'loginDuplicate',
      );
      expect(await harness.server.sql`select * from bank_logins where id = ${second.id}`).toEqual(before);
      expect(await storedUsername(harness, second.id)).toBe(otherCredentials.username);
      expect((await harness.call('PUT', `/api/bank-logins/${second.id}/credentials`, alice.cookie, newCredentials)).status).toBe(204);
      const own = { username: fakeIng.userId, pin: `${fakeIng.pin}-new` };
      expect((await harness.call('PUT', `/api/bank-logins/${first.id}/credentials`, alice.cookie, own)).status).toBe(204);
      const bobs = await createdLogin(harness, bob.cookie);
      expect(await storedUsername(harness, bobs.id)).toBe(fakeIng.userId);
      const otherBank = await insertLogin(harness, { userId: alice.id, bankCode: '12030000' });
      const unheld = [await insertLogin(harness, {}), await insertLogin(harness, {})];
      for (const id of [otherBank, ...unheld]) expect(await app.bankCredentials.save(id, own, fakeNow())).toBe('saved');
      await sealedWithOtherKey(harness, first.id);
      const third = await createdLogin(harness, alice.cookie, { ...newLogin, label: 'Third' });
      expect((await loginsOf(harness, alice.cookie)).map((login) => login.id)).toEqual([first.id, second.id, third.id]);
    });
  });

  test('a user deleted while creating a login gets 401 signInRequired and no login is created', async () => {
    await withBankHarness(async (harness) => {
      const { app } = harness.server;
      const { cookie } = await member(harness, 'alice');
      const create = spyOn(app.bankLogins, 'create').mockResolvedValueOnce({ kind: 'notFound' });
      try {
        await expectFailure(await harness.call('POST', '/api/bank-logins', cookie, newLogin), 401, 'signInRequired');
      } finally {
        create.mockRestore();
      }
      const gone = await member(harness, 'gone');
      await harness.server.sql`delete from users where id = ${gone.id}`;
      const input = {
        bankCode: ing,
        label: 'Gone',
        credentials: { username: fakeIng.userId, pin: fakeIng.pin },
        sync: defaultAutomaticSync,
      };
      for (const userId of [gone.id, '', 'not-a-uuid', `${missingId}x`])
        expect(await app.bankLogins.create(userId, input, fakeNow())).toEqual({ kind: 'notFound' });
      expect(await loginCount(harness)).toBe(0);
    });
  });

  test('rename trims the label to 1 to 100 characters and refuses an empty, long, control or non-string label', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const path = `/api/bank-logins/${login.id}`;
      const renamed = await harness.call('PATCH', path, cookie, { label: ' Joint account ' });
      expect(renamed.status).toBe(200);
      expect(await renamed.json()).toEqual({ ...login, label: 'Joint account' });
      const accepted: readonly (readonly [string, string])[] = [
        ['\tGiro\n', 'Giro'],
        ['a', 'a'],
        ['ä'.repeat(100), 'ä'.repeat(100)],
        ['😀'.repeat(100), '😀'.repeat(100)],
        [` ${'a'.repeat(100)} `, 'a'.repeat(100)],
      ];
      for (const [label, shown] of accepted) {
        const response = await harness.call('PATCH', path, cookie, { label });
        expect(((await response.json()) as LoginBody).label).toBe(shown);
      }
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
        3,
        null,
        ['a'],
        { label: 'a' },
      ];
      for (const label of refused) await expectFailure(await harness.call('PATCH', path, cookie, { label }), 400, 'labelInvalid');
      await expectFailure(await harness.call('PATCH', path, cookie, { label: 'x', pin: fakeIng.pin }), 400, 'invalidRequest');
      expect((await loginOf(harness, login.id, cookie)).label).toBe('a'.repeat(100));
    });
  });

  test('a new login without sync answers automatic sync off at 06:00', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      expect(login.sync).toEqual({ enabled: false, time: '06:00' });
      expect(await loginsOf(harness, cookie)).toEqual([login]);
      expect(await harness.server.sql`select sync_enabled, sync_time from bank_logins where id = ${login.id}`).toEqual([
        { sync_enabled: false, sync_time: '06:00' },
      ]);
    });
  });

  test('a new login stores the sync it was created with', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie, { ...newLogin, sync: { enabled: true, time: '21:15' } });
      expect(login.sync).toEqual({ enabled: true, time: '21:15' });
      expect(await loginOf(harness, login.id, cookie)).toEqual(login);
      expect(await loginsOf(harness, cookie)).toEqual([login]);
    });
  });

  test('PATCH changes only the sync parts it names', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const path = `/api/bank-logins/${login.id}`;
      const patched = async (body: unknown): Promise<LoginBody> => {
        const response = await harness.call('PATCH', path, cookie, body);
        expect(response.status).toBe(200);
        return (await response.json()) as LoginBody;
      };
      expect(await patched({ sync: { time: '07:30' } })).toEqual({ ...login, sync: { enabled: false, time: '07:30' } });
      expect(await patched({ sync: { enabled: true } })).toEqual({ ...login, sync: { enabled: true, time: '07:30' } });
      expect(await patched({ label: 'X' })).toEqual({ ...login, label: 'X', sync: { enabled: true, time: '07:30' } });
      const both = await patched({ label: ' Both ', sync: { enabled: false, time: '23:59' } });
      expect(both).toEqual({ ...login, label: 'Both', sync: { enabled: false, time: '23:59' } });
      expect(await patched({ sync: { enabled: true, time: '00:00' } })).toEqual({ ...both, sync: { enabled: true, time: '00:00' } });
      expect(await harness.server.sql`select label, sync_enabled, sync_time from bank_logins where id = ${login.id}`).toEqual([
        { label: 'Both', sync_enabled: true, sync_time: '00:00' },
      ]);
    });
  });

  test('a bad sync part answers invalidRequest and changes nothing', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie, { ...newLogin, sync: { enabled: true, time: '21:15' } });
      const rows = async () => harness.server.sql`select * from bank_logins order by id`;
      const before = await rows();
      const path = `/api/bank-logins/${login.id}`;
      const badChanges: readonly unknown[] = [
        { sync: {} },
        { sync: { time: '24:00' } },
        { sync: { time: '6:00' } },
        { sync: { time: '06:60' } },
        { sync: { time: 600 } },
        { sync: { enabled: 'yes' } },
        { sync: { enabled: true, extra: 1 } },
        { sync: null },
        { sync: [] },
        { sync: 'on' },
        { label: 'Fine', sync: { time: '25:00' } },
        {},
      ];
      for (const body of badChanges) await expectFailure(await harness.call('PATCH', path, cookie, body), 400, 'invalidRequest');
      const badSyncs: readonly unknown[] = [
        { enabled: true },
        { time: '06:00' },
        {},
        { enabled: true, time: '24:00' },
        { enabled: 1, time: '06:00' },
        { enabled: true, time: '06:00', extra: 1 },
        null,
      ];
      for (const sync of badSyncs) {
        const body = { ...newLogin, ...otherCredentials, sync };
        await expectFailure(await harness.call('POST', '/api/bank-logins', cookie, body), 400, 'invalidRequest');
      }
      expect(await rows()).toEqual(before);
      expect(await loginOf(harness, login.id, cookie)).toEqual(login);
    });
  });

  test("PATCH of another user's login answers notFound", async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const login = await createdLogin(harness, alice.cookie);
      const rows = async () => harness.server.sql`select * from bank_logins order by id`;
      const before = await rows();
      for (const body of [{ sync: { enabled: true } }, { label: 'Mine', sync: { time: '07:00' } }, { sync: { time: 'bad' } }])
        await expectFailure(await harness.call('PATCH', `/api/bank-logins/${login.id}`, bob.cookie, body), 404, 'notFound');
      const change = { sync: { enabled: true } };
      expect(await harness.server.app.bankLogins.change(bob.id, login.id, change, fakeNow())).toBe('notFound');
      expect(await harness.server.app.bankLogins.change(alice.id, login.id.toUpperCase(), change, fakeNow())).toBe('notFound');
      expect(await rows()).toEqual(before);
      expect(await loginOf(harness, login.id, alice.cookie)).toEqual(login);
    });
  });

  test('the scheduled candidates list only logins with automatic sync on, with their time', async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const alice = await member(harness, 'alice');
      const on = await createdLogin(harness, alice.cookie, { ...newLogin, sync: { enabled: true, time: '21:15' } });
      const off = await createdLogin(harness, alice.cookie, { ...newLogin, ...otherCredentials, sync: { enabled: false, time: '05:00' } });
      const unset = await createdLogin(harness, alice.cookie, { ...newLogin, ...newCredentials });
      for (const [index, id] of [on.id, off.id, unset.id].entries()) {
        await sql`update bank_logins set created_at = ${`2026-01-0${index + 1}T00:00:00Z`} where id = ${id}`;
        await sql`
          insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
          values (${`scheduled-${index}`}, ${ing}, ${numbered(index)}, 'EUR', ${id}, now())`;
      }
      const logins = new PostgresScheduledLogins(harness.server.app.db);
      const candidate = (id: string, hour: number, minute: number) => ({
        id,
        bankCode: ing,
        webSignInConfirmedAt: fakeNow(),
        syncTime: { hour, minute },
      });
      expect(await logins.candidates()).toEqual([candidate(on.id, 21, 15)]);
      const patch = async (id: string, sync: unknown) =>
        expect((await harness.call('PATCH', `/api/bank-logins/${id}`, alice.cookie, { sync })).status).toBe(200);
      await patch(unset.id, { enabled: true });
      await patch(on.id, { time: '00:00' });
      expect(await logins.candidates()).toEqual([candidate(on.id, 0, 0), candidate(unset.id, 6, 0)]);
      await patch(on.id, { enabled: false });
      await patch(off.id, { enabled: true });
      expect(await logins.candidates()).toEqual([candidate(off.id, 5, 0), candidate(unset.id, 6, 0)]);
    });
  });

  test('replacing the credentials seals them, lifts the auth halt, confirms the web sign-in and keeps the session only for the same username when it opens', async () => {
    await withBankHarness(async (harness) => {
      const { app } = harness.server;
      const { id: aliceId, cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const path = `/api/bank-logins/${login.id}/credentials`;
      const readable = await sealText(app.sessionKey, login.id, 'stored-session');
      await harness.server.sql`
        update bank_logins set auth_halted = true, web_sign_in_confirmed_at = ${earlier}, updated_at = ${earlier},
          session_ciphertext = ${readable} where id = ${login.id}`;
      expect(await sessionOf(harness, login.id)).toEqual(Buffer.from(readable));
      for (const body of [{ username: fakeIng.userId, pin: '' }, { username: '', pin: fakeIng.pin }, { pin: fakeIng.pin }])
        await expectFailure(await harness.call('PUT', path, cookie, body), 400, 'credentialsInvalid');
      await expectFailure(await harness.call('PUT', path, cookie, { ...otherCredentials, bank: 'ing' }), 400, 'invalidRequest');
      expect((await loginOf(harness, login.id, cookie)).authHalted).toBe(true);
      expect(await storedUsername(harness, login.id)).toBe(fakeIng.userId);
      const samePerson = { username: fakeIng.userId, pin: `${fakeIng.pin}-new` };
      const kept = await harness.call('PUT', path, cookie, samePerson);
      expect(`${kept.status} ${await kept.text()}`).toBe('204 ');
      expect(await app.bankCredentials.open(login.id)).toEqual({ kind: 'opened', credentials: samePerson });
      expect(await sessionOf(harness, login.id)).toEqual(Buffer.from(readable));
      expect(
        await harness.server.sql`
          select auth_halted as halted, web_sign_in_confirmed_at as confirmed, updated_at as updated from bank_logins where id = ${login.id}`,
      ).toEqual([{ halted: false, confirmed: fakeNow(), updated: fakeNow() }]);
      expect(await loginOf(harness, login.id, cookie)).toEqual({ ...login, authHalted: false });
      const foreign = await sealText(await newKey(), login.id, 'stored-session');
      const unknownFormat = Uint8Array.of(2, ...readable.slice(1));
      for (const unopened of [session, foreign, unknownFormat]) {
        await harness.server.sql`update bank_logins set session_ciphertext = ${unopened} where id = ${login.id}`;
        expect(await sessionOf(harness, login.id)).toEqual(Buffer.from(unopened));
        expect((await harness.call('PUT', path, cookie, samePerson)).status).toBe(204);
        expect(await sessionOf(harness, login.id)).toBeNull();
        expect(await storedUsername(harness, login.id)).toBe(fakeIng.userId);
      }
      expect((await harness.call('PUT', path, cookie, otherCredentials)).status).toBe(204);
      expect(await storedUsername(harness, login.id)).toBe(otherCredentials.username);
      expect(await sessionOf(harness, login.id)).toBeNull();
      await sealedWithOtherKey(harness, login.id, otherCredentials);
      await harness.server.sql`update bank_logins set session_ciphertext = ${session} where id = ${login.id}`;
      expect((await harness.call('PUT', path, cookie, otherCredentials)).status).toBe(204);
      expect(await sessionOf(harness, login.id)).toBeNull();
      expect((await loginOf(harness, login.id, cookie)).credentials).toBe('stored');
      const bare = await insertLogin(harness, { userId: aliceId, loginKey: ing });
      await harness.server.sql`update bank_logins set session_ciphertext = ${session} where id = ${bare}`;
      expect((await harness.call('PUT', `/api/bank-logins/${bare}/credentials`, cookie, newCredentials)).status).toBe(204);
      expect(await sessionOf(harness, bare)).toBeNull();
      expect(await loginOf(harness, bare, cookie)).toMatchObject({ credentials: 'stored', authHalted: false });
    });
  });

  test('delete removes the login with its credentials, accounts, depots, listing and history and keeps the data of others', async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const held = await seedHeldData(sql, alice.id, 'alice-login');
      const kept = await seedHeldData(sql, bob.id, 'bob-login');
      expect((await harness.call('PUT', `/api/bank-logins/${held.loginId}/credentials`, alice.cookie, newCredentials)).status).toBe(204);
      await seedListing(harness, held.loginId);
      await seedListing(harness, kept.loginId);
      await expectFailure(await harness.call('DELETE', `/api/bank-logins/${held.loginId}`, bob.cookie), 404, 'notFound');
      expect(await rowCounts(sql)).toEqual(eachTable(2));
      const deleted = await harness.call('DELETE', `/api/bank-logins/${held.loginId}`, alice.cookie);
      expect(`${deleted.status} ${await deleted.text()}`).toBe('204 ');
      expect(await rowCounts(sql)).toEqual(eachTable(1));
      expect(await sql`select login_key from bank_logins`).toEqual([{ login_key: 'bob-login' }]);
      expect(await sql`select login_id from bank_login_listing`).toEqual([{ login_id: kept.loginId }]);
      expect(await harness.server.app.bankCredentials.state(held.loginId)).toBe('missing');
      await expectFailure(await harness.call('GET', `/api/bank-logins/${held.loginId}`, alice.cookie), 404, 'notFound');
      await expectFailure(await harness.call('DELETE', `/api/bank-logins/${held.loginId}`, alice.cookie), 404, 'notFound');
      expect(await loginsOf(harness, alice.cookie)).toEqual([]);
      expect(await sql`select count(*)::int as n from users`).toEqual([{ n: 2 }]);
    });
  });

  test('delete keeps an account a co-owner owns detached for them and deletes one only a viewer shares', async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const joint = await seedHeldData(sql, alice.id, 'alice-login');
      const viewed = await seedHeldData(sql, alice.id, 'alice-second');
      await sql`insert into account_access (account_id, user_id, role) values (${joint.accountId}, ${bob.id}, 'owner')`;
      await sql`insert into account_access (account_id, user_id, role) values (${viewed.accountId}, ${bob.id}, 'viewer')`;
      for (const loginId of [joint.loginId, viewed.loginId])
        expect((await harness.call('DELETE', `/api/bank-logins/${loginId}`, alice.cookie)).status).toBe(204);
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: joint.accountId, login_id: null }]);
      expect(await sql`select account_id, user_id, role from account_access`).toEqual([
        { account_id: joint.accountId, user_id: bob.id, role: 'owner' },
      ]);
      expect(await rowCounts(sql)).toEqual(
        eachTable(1, { bank_logins: 0, depots: 0, depot_access: 0, depot_statements: 0, depot_holdings: 0 }),
      );
      expect((await harness.call('GET', `/api/accounts/${joint.accountId}/bookings`, bob.cookie)).status).toBe(200);
    });
  });

  test('another user, an admin, a missing, a malformed or an unstored id and a login without holder get 404 on every login route and change nothing', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const root = await member(harness, 'root', true);
      const { id } = await createdLogin(harness, alice.cookie);
      await harness.server.sql`update bank_logins set web_sign_in_confirmed_at = ${earlier}, auth_halted = true where id = ${id}`;
      const unheld = await insertLogin(harness, {});
      const login = await loginOf(harness, id, alice.cookie);
      const rows = async () => harness.server.sql`select * from bank_logins order by id`;
      const before = await rows();
      const attempts: readonly (readonly [string, string])[] = [
        [bob.cookie, id],
        [root.cookie, id],
        [alice.cookie, missingId],
        [alice.cookie, 'not-a-uuid'],
        [alice.cookie, id.toUpperCase()],
        [alice.cookie, `{${id}}`],
        [alice.cookie, id.replaceAll('-', '')],
        [alice.cookie, unheld],
      ];
      const answers: string[] = [];
      for (const [cookie, target] of attempts) {
        for (const [method, suffix, body] of loginRoutes) {
          const response = await harness.call(method, `/api/bank-logins/${encodeURIComponent(target)}${suffix}`, cookie, body);
          answers.push(`${method} ${suffix} ${response.status} ${await response.text()}`);
        }
      }
      expect(answers).toEqual(
        attempts.flatMap(() => loginRoutes.map(([method, suffix]) => `${method} ${suffix} 404 {"error":"notFound"}`)),
      );
      for (const cookie of [bob.cookie, root.cookie]) expect(await loginsOf(harness, cookie)).toEqual([]);
      expect(await loginOf(harness, id, alice.cookie)).toEqual(login);
      expect(await rows()).toEqual(before);
      expect(await storedUsername(harness, id)).toBe(fakeIng.userId);
      expect(harness.server.app.runner.running(id)).toBeUndefined();
      expect(harness.built()).toBe(0);
    });
  });

  test('a login of another bank code is left out of the list and answers 404 on every login route', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const login = await createdLogin(harness, alice.cookie);
      const otherId = await insertLogin(harness, { userId: alice.id, bankCode: '12345678' });
      await harness.server.sql`update bank_logins set label = 'Other bank' where id = ${otherId}`;
      expect(await loginsOf(harness, alice.cookie)).toEqual([login]);
      const answers: string[] = [];
      for (const [method, suffix, body] of loginRoutes) {
        const response = await harness.call(method, `/api/bank-logins/${otherId}${suffix}`, alice.cookie, body);
        answers.push(`${method} ${suffix} ${response.status} ${await response.text()}`);
      }
      expect(answers).toEqual(loginRoutes.map(([method, suffix]) => `${method} ${suffix} 404 {"error":"notFound"}`));
      expect(
        await harness.server.sql`
          select label, credentials_ciphertext is null as bare, web_sign_in_confirmed_at as confirmed, auth_halted as halted
          from bank_logins where id = ${otherId}`,
      ).toEqual([{ label: 'Other bank', bare: true, confirmed: null, halted: true }]);
      expect(harness.server.app.runner.running(otherId)).toBeUndefined();
      expect(harness.built()).toBe(0);
    });
  });

  test('every write checks the Origin and the JSON content type before anything else', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const routes: readonly (readonly [Method, string, unknown])[] = [
        ['POST', '/api/bank-logins', newLogin],
        ...writeRoutes.map(([method, suffix, body]) => [method, `/api/bank-logins/${login.id}${suffix}`, body] as const),
      ];
      const answers: string[] = [];
      for (const [method, path, body] of routes) {
        const send = (headers: Record<string, string>) =>
          harness.raw(path, { method, headers: { cookie, ...headers }, body: JSON.stringify(body ?? {}) });
        const foreign = await send({ origin: 'http://evil.test', 'content-type': 'application/json' });
        const plain = await send({ origin: harness.server.origin, 'content-type': 'text/plain' });
        answers.push(`${method} ${foreign.status} ${await foreign.text()} ${plain.status} ${await plain.text()}`);
      }
      expect(answers).toEqual(routes.map(([method]) => `${method} 403 {"error":"originRejected"} 400 {"error":"invalidRequest"}`));
      expect(await loginCount(harness)).toBe(1);
      expect(await loginOf(harness, login.id, cookie)).toEqual(login);
      expect(await storedUsername(harness, login.id)).toBe(fakeIng.userId);
      expect(harness.built()).toBe(0);
    });
  });
});
