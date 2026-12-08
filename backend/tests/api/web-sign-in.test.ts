import { describe, expect, test } from 'bun:test';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { ingWebSignInRule } from '../../src/banking/fints/ing-web-sign-in';
import { syncWindow } from '../../src/banking/sync-window';
import { webSignInStatuses } from '../../src/banking/web-sign-in';
import { loginResponse } from '../../src/http/bank-login-schemas';
import { createdLogin, loginOf, member, newLogin, now, settled, storedUsername, withBankHarness } from '../fixtures/bank-login-api';
import { databaseAvailable } from '../fixtures/test-database';

const day = 86_400_000;
const dueAt = new Date(fakeNow().getTime() + ingWebSignInRule.intervalDays * day).toISOString();
const syncedWindow = syncWindow(null, accountDay(fakeNow()));
const session = new Uint8Array([1, 2, 3]);
const approvalNeeded = new Date('2026-02-01T06:00:00.000Z');

describe.skipIf(!databaseAvailable)('web sign-in', () => {
  test('Done restarts the timer and lifts the halt of this login only, keeps its credentials, session and approval need, and the next sync uses the stored login', async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const { id: userId, cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const other = await createdLogin(harness, cookie, { ...newLogin, username: 'second-customer' });
      const [account]: { id: string }[] = await sql`
        insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
        values (${fakeIng.accountKey}, '50010517', ${fakeIng.iban}, 'EUR', ${login.id}, now()) returning id`;
      await sql`insert into account_access (account_id, user_id, role) values (${account?.id ?? ''}, ${userId}, 'owner')`;
      for (const id of [login.id, other.id])
        await sql`
          update bank_logins set auth_halted = true, web_sign_in_confirmed_at = null, session_ciphertext = ${session},
            approval_needed_at = ${approvalNeeded}, updated_at = '2026-01-01T00:00:00Z' where id = ${id}`;
      const before = await sql`select * from bank_logins where id = ${login.id}`;
      const untouched = await sql`select * from bank_logins where id = ${other.id}`;
      const halted = await loginOf(harness, login.id, cookie);
      expect(halted).toMatchObject({ authHalted: true, webSignIn: { confirmedAt: null, dueAt: null, status: 'unknown' } });
      const done = await harness.call('POST', `/api/bank-logins/${login.id}/web-sign-in`, cookie);
      expect(done.status).toBe(200);
      const confirmed = { ...halted, authHalted: false, webSignIn: { confirmedAt: now, dueAt, status: 'ok' } };
      expect(await done.json()).toEqual(confirmed);
      expect(await loginOf(harness, login.id, cookie)).toEqual(confirmed);
      expect(await sql`select * from bank_logins where id = ${login.id}`).toEqual([
        { ...before[0], web_sign_in_confirmed_at: fakeNow(), auth_halted: false, updated_at: fakeNow() },
      ]);
      expect(
        await sql`select session_ciphertext as session, approval_needed_at as approval from bank_logins where id = ${login.id}`,
      ).toEqual([{ session: Buffer.from(session), approval: approvalNeeded }]);
      expect(await sql`select * from bank_logins where id = ${other.id}`).toEqual(untouched);
      expect(await storedUsername(harness, login.id)).toBe(fakeIng.userId);
      expect(harness.built()).toBe(0);
      await sql`update bank_logins set session_ciphertext = null where id = ${login.id}`;
      const wires: string[] = [];
      const bank = fakeIngBank('initial', 'mt940', { accountKey: fakeIng.accountKey, ...syncedWindow });
      harness.use((url, wire) => {
        wires.push(wire);
        return bank.exchange(url, wire);
      });
      expect((await harness.call('POST', `/api/bank-logins/${login.id}/sync`, cookie)).status).toBe(202);
      const synced = await settled(harness, login.id, cookie);
      expect(synced.lastRun).toMatchObject({ kind: 'sync', result: 'complete', reason: null });
      expect(synced.accounts).toMatchObject([{ id: account?.id, lastResult: 'complete' }]);
      expect(synced).toMatchObject({ authHalted: false, credentials: 'stored', webSignIn: confirmed.webSignIn });
      expect(wires.length).toBeGreaterThan(0);
      expect(wires.every((wire) => wire.includes(fakeIng.userId))).toBe(true);
      expect(harness.built()).toBe(1);
    });
  });

  test('Done on a login that is not halted only restarts the timer', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      await harness.server.sql`update bank_logins set web_sign_in_confirmed_at = '2025-10-01T00:00:00Z' where id = ${login.id}`;
      expect((await loginOf(harness, login.id, cookie)).webSignIn?.status).toBe('overdue');
      const done = await harness.call('POST', `/api/bank-logins/${login.id}/web-sign-in`, cookie);
      expect(done.status).toBe(200);
      expect(await done.json()).toEqual({ ...login, webSignIn: { confirmedAt: now, dueAt, status: 'ok' } });
      expect(await storedUsername(harness, login.id)).toBe(fakeIng.userId);
      expect(harness.built()).toBe(0);
    });
  });

  test('an ING login is due 90 days after its last confirmation, dueSoon from 7 days before and overdue from the due time', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      expect(webSignInStatuses).toEqual(['unknown', 'ok', 'dueSoon', 'overdue']);
      const at = fakeNow().getTime();
      const shownAfter = async (ms: number) => {
        await harness.server.sql`update bank_logins set web_sign_in_confirmed_at = ${new Date(at - ms)} where id = ${login.id}`;
        const shown = await loginOf(harness, login.id, cookie);
        expect<unknown>(loginResponse.parse(shown)).toEqual(shown);
        return shown.webSignIn;
      };
      expect(await shownAfter(10 * day)).toEqual({
        confirmedAt: new Date(at - 10 * day).toISOString(),
        dueAt: new Date(at + 80 * day).toISOString(),
        status: 'ok',
      });
      const cases: readonly (readonly [number, string])[] = [
        [0, 'ok'],
        [83 * day - 1, 'ok'],
        [83 * day, 'dueSoon'],
        [90 * day - 1, 'dueSoon'],
        [90 * day, 'overdue'],
        [400 * day, 'overdue'],
      ];
      const statuses: string[] = [];
      for (const [ms] of cases) statuses.push((await shownAfter(ms))?.status ?? 'none');
      expect(statuses).toEqual(cases.map(([, status]) => status));
      expect(await shownAfter(90 * day)).toEqual({
        confirmedAt: new Date(at - 90 * day).toISOString(),
        dueAt: fakeNow().toISOString(),
        status: 'overdue',
      });
    });
  });
});
