import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { eq } from 'drizzle-orm';
import type { LoginIdentity } from '../../src/banking/account-store-checks';
import type { Booking, PendingEntry, ReadAccount } from '../../src/banking/fints/types';
import { stateDigest } from '../../src/banking/state-values';
import { syncAccount } from '../../src/banking/sync';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { balanceSnapshots, bookings } from '../../src/storage/schema';
import {
  account,
  accountKey,
  balance,
  big,
  booking,
  committedState,
  counts,
  delivery,
  first,
  loginKey,
  newKey,
  rejectionOf,
  second,
  third,
  window,
  withClient,
  withLoginStore,
  withStore,
} from '../fixtures/postgres-store';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const acknowledge = { acknowledgeUnknownOutcome: true } as const;
const readWindow = { accountKey, ...window } as const;
const otherLogin = '12030000';
const purchase: Booking = {
  entryStatus: 'booked',
  bookingDate: '2026-01-11',
  valueDate: '2026-01-12',
  amountMinor: -155n,
  currency: 'EUR',
};
const reserved: PendingEntry = { bookingDate: '2026-01-30', amountMinor: -1n, currency: 'EUR' };

function closingReader(read: readonly Booking[], closingMinor: bigint, pending: readonly PendingEntry[] = []): ReadAccount {
  return async (request) => ({
    kind: 'complete',
    bookings: read,
    pending,
    balance,
    closingBalance: { day: request.to, amountMinor: closingMinor, currency: 'EUR' },
    session: 'fixture-session',
  });
}

async function storedState(sql: SQL) {
  return {
    counts: await counts(sql),
    state: await sql`select window_from::text, window_to::text, through::text from sync_state`,
    bookings: await sql`select id, last_seen_run::text from bookings order by id`,
    closings: await sql`select sync_run_id::text, day::text, amount_minor::text, currency from closing_balances order by id`,
    pending: await sql`select sync_run_id::text, position, amount_minor::text from pending_bookings order by id`,
  };
}

async function commitInitial(store: PostgresAccountStore, rows = [first, second, third]) {
  expect(
    await store.withAccount(accountKey, window, async (tx) => {
      await tx.commit(committedState(rows), delivery(rows));
      return 'committed';
    }),
  ).toBe('committed');
}

async function crash(database: DatabaseSettings, store: PostgresAccountStore) {
  return store.withAccount(accountKey, window, async () => {
    const terminated = await withClient(
      database,
      (sql) => sql`select pg_terminate_backend(pid, 5000) as ok from (select distinct pid from pg_locks
        where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())) held`,
    );
    expect(terminated).toEqual([{ ok: true }]);
    return 'survived';
  });
}

function sessionBytes(sql: SQL): Promise<Buffer> {
  return sql`select session_ciphertext from bank_logins`.then((rows: { session_ciphertext: Uint8Array }[]) =>
    Buffer.from(rows[0]?.session_ciphertext ?? new Uint8Array()),
  );
}

describe.skipIf(!databaseAvailable)('PostgreSQL account store transactions', () => {
  test('a commit writes bookings, a balance snapshot, the state and the finished run in one transaction', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        await withClient(database, async (sql) => {
          const result = await store.withAccount(accountKey, window, async (tx) => {
            expect(tx.state).toEqual({ authHalted: false, session: null, committed: null });
            await tx.commit(committedState([first, second, third]), delivery([first, second, third], 3));
            expect(await counts(sql)).toEqual({ bookings: 0, snapshots: 0, states: 0, runs: 1, open: 1 });
            return 'done';
          });
          expect(result).toBe('done');
          expect(await counts(sql)).toEqual({ bookings: 3, snapshots: 1, states: 1, runs: 1, open: 0 });
          const runs = await sql`select result, added, window_from::text as "from", window_to::text as "to" from sync_runs`;
          expect(runs).toEqual([{ result: 'complete', added: 3, from: window.from, to: window.to }]);
          const ids = await sql`select first_seen_run = last_seen_run as same from bookings`;
          expect(ids).toEqual([{ same: true }, { same: true }, { same: true }]);
        });
      });
    });
  });

  test('a complete sync whose closing insert fails returns deliveryFailed, rolls back every row and keeps the checkpoint', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        expect(await syncAccount(store, readWindow, closingReader([purchase], 1n, [reserved]))).toMatchObject({ kind: 'complete' });
        await withClient(database, async (sql) => {
          const before = await storedState(sql);
          const checkpoint = await store.withAccount(accountKey, null, async (tx) => tx.state);
          await sql`create function refuse_closing() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`;
          await sql`create trigger refuse_closing before insert on closing_balances for each row execute function refuse_closing()`;
          const later = { ...purchase, bookingDate: '2026-01-20', valueDate: '2026-01-20' };
          expectSafeDiagnostic(await syncAccount(store, readWindow, closingReader([purchase, later], 2n, [reserved, reserved]))).toEqual({
            kind: 'deliveryFailed',
            reason: 'deliveryFailed',
          });
          expect(before.counts).toEqual({ bookings: 1, snapshots: 1, states: 1, runs: 1, open: 0 });
          expect(before.pending).toHaveLength(1);
          expect(await storedState(sql)).toEqual({ ...before, counts: { bookings: 1, snapshots: 1, states: 1, runs: 2, open: 0 } });
          expect(await store.withAccount(accountKey, null, async (tx) => tx.state)).toEqual(checkpoint);
          expect(await sql`select result from sync_runs order by id`).toEqual([{ result: 'complete' }, { result: 'rejected' }]);
        });
      });
    });
  });

  test('a finished run stores the fixed reason the op returned unless it committed a delivery', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const skipped = { kind: 'incomplete', reason: 'windowSkipsCheckpoint' } as const;
        expect(await store.withAccount(accountKey, window, async () => 'read only')).toBe('read only');
        expect(await store.withAccount(accountKey, window, async () => skipped)).toEqual(skipped);
        expect(await store.withAccount(accountKey, window, async () => ({ kind: 'x', reason: 'notAReason' }))).toEqual({
          kind: 'x',
          reason: 'notAReason',
        });
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState([first]), delivery([first]));
            return skipped;
          }),
        ).toEqual(skipped);
        const clash = { ...booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }), matchKey: first.matchKey };
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            expect(
              await rejectionOf(tx.commit(committedState([first, third, clash], 'fixture-session-new'), delivery([third, clash]))),
            ).toEqual({
              reason: 'stateWriteFailed',
              message: '',
            });
            return { kind: 'deliveryFailed', reason: 'deliveryFailed' } as const;
          }),
        ).toEqual({ kind: 'deliveryFailed', reason: 'deliveryFailed' });
        for (const value of [{ kind: 'authHalted' }, { kind: 'authHalted', reason: 'loginRejected' }] as const) {
          expect(
            await store.withAccount(accountKey, window, async (tx) => {
              await tx.commit({ ...tx.state, authHalted: true });
              return value;
            }),
          ).toEqual(value);
        }
        await withClient(database, async (sql) => {
          expect(await sql`select result, reason, finished_at is not null as finished from sync_runs order by id`).toEqual([
            { result: 'noChange', reason: null, finished: true },
            { result: 'noChange', reason: 'windowSkipsCheckpoint', finished: true },
            { result: 'noChange', reason: null, finished: true },
            { result: 'complete', reason: null, finished: true },
            { result: 'rejected', reason: 'deliveryFailed', finished: true },
            { result: 'stateUpdated', reason: null, finished: true },
            { result: 'stateUpdated', reason: 'loginRejected', finished: true },
          ]);
          expect(await sql`select auth_halted from bank_logins`).toEqual([{ auth_halted: true }]);
          expect(await counts(sql)).toMatchObject({ bookings: 1, snapshots: 1 });
        });
      });
    });
  });

  test('a run whose reason cannot be saved keeps the committed auth halt', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        await sql`create function refuse_reason() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`;
        await sql`create trigger refuse_reason before update of reason on sync_runs for each row when (old.finished_at is not null) execute function refuse_reason()`;
      });
      await withStore(database, await newKey(), async (store) => {
        const value = { kind: 'authHalted', reason: 'loginRejected' } as const;
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit({ ...tx.state, authHalted: true });
            return value;
          }),
        ).toEqual(value);
      });
      await withClient(database, async (sql) => {
        expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'stateUpdated', reason: null }]);
        expect(await sql`select auth_halted from bank_logins`).toEqual([{ auth_halted: true }]);
        await sql`drop trigger refuse_reason on sync_runs`;
        await sql`drop function refuse_reason`;
      });
    });
  });

  test('amount 9007199254740993n round-trips exactly through the store', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store, db) => {
        await commitInitial(store);
        const [stored] = await db.select({ amountMinor: bookings.amountMinor }).from(bookings).where(eq(bookings.id, third.id));
        expect(stored?.amountMinor).toBe(big);
        const [snapshot] = await db.select({ amountMinor: balanceSnapshots.amountMinor }).from(balanceSnapshots);
        expect(snapshot?.amountMinor).toBe(big);
        const state = await store.withAccount(accountKey, window, async (tx) => tx.state);
        expect(state).toMatchObject({ committed: { balance: { amountMinor: '9007199254740993' } } });
      });
    });
  });

  test('a crash inside the run gives recoveryRequired on the next call from a new connection', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
        await commitInitial(store);
        expectSafeDiagnostic((await crash(database, store)) as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
      });
      await withStore(database, key, async (store) => {
        let called = false;
        const result = await store.withAccount(accountKey, window, async () => {
          called = true;
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
        expect(called).toBe(false);
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
        expect(await store.resetAuth(loginKey, { discardSession: true })).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
      });
      await withClient(database, async (sql) =>
        expect(await counts(sql)).toEqual({ bookings: 3, snapshots: 1, states: 1, runs: 2, open: 1 }),
      );
    });
  });

  test.each(['repeatable read', 'serializable'])(
    'a database default of %s still commits a read and finishes its run',
    async (isolation) => {
      await withTestDatabase(async (database) => {
        await withClient(database, (sql) =>
          sql.unsafe(`alter database ${database.name} set default_transaction_isolation = '${isolation}'`),
        );
        await withStore(database, await newKey(), async (store) => {
          await commitInitial(store, [first]);
          expect(
            await store.withAccount(accountKey, window, async (tx) => {
              await tx.commit(committedState([first, third]), delivery([third], 1));
              return 'second read committed';
            }),
          ).toBe('second read committed');
          expect(await store.withAccount(accountKey, window, async () => 'no change')).toBe('no change');
        });
        await withClient(database, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 2, states: 1, runs: 3, open: 0 });
          expect(await sql`select result from sync_runs order by id`).toEqual([
            { result: 'complete' },
            { result: 'complete' },
            { result: 'noChange' },
          ]);
        });
      });
    },
  );

  test.each(['idle_in_transaction_session_timeout', 'transaction_timeout'])(
    'a server %s does not end the held transaction',
    async (setting) => {
      await withTestDatabase(async (database) => {
        await withClient(database, (sql) => sql.unsafe(`alter database ${database.name} set ${setting} = '200ms'`));
        await withStore(database, await newKey(), async (store) => {
          const result = await store.withAccount(accountKey, window, async (tx) => {
            await Bun.sleep(600);
            await tx.commit(committedState([first]), delivery([first]));
            return 'slow read committed';
          });
          expect(result).toBe('slow read committed');
        });
      });
    },
  );

  test('a missing accounts row during the lock query gives stateUnreadable, not busy', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
        expect(await store.withAccount(accountKey, null, async () => 'ran')).toBe('ran');
        await withClient(database, (sql) => sql`delete from sync_state`);
        await withClient(database, (sql) => sql`delete from accounts`);
        expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        await withClient(database, async (sql) => {
          await sql`delete from account_access`;
          await sql`delete from accounts`;
          await sql`delete from bank_logins`;
        });
        expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
      });
    });
  });

  test('database errors map to fixed reasons without exception text', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase({ ...database, name: 'fylgja_missing_database' });
      try {
        const store = new PostgresAccountStore(db, await newKey(), account);
        const result = await store.withAccount(accountKey, window, async () => 'ran');
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});

describe.skipIf(!databaseAvailable)('PostgreSQL account store stored evidence and sessions', () => {
  test('stored evidence that breaks the committed rules gives stateUnreadable without starting a run', async () => {
    const corruptions = [
      `update bookings set occurrence = 3 where occurrence = 2`,
      `update bookings set occurrence = 0 where occurrence = 1 and booking_date = '2026-01-05'`,
      `update bookings set text_digest = 'not a digest' where occurrence = 2`,
      `update bookings set reference_digest = upper(reference_digest) where reference_digest is not null`,
      `update bookings set match_key = 'short' where booking_date = '2026-01-05'`,
      `update bookings set booking_date = '2026-02-15' where booking_date = '2026-01-05'`,
      `update bookings set booking_date = '2026-01-12' where occurrence = 2`,
      `update balance_snapshots set currency = 'eur'`,
      `update balance_snapshots set currency = 'USD' where id = (select max(id) from balance_snapshots)`,
    ];
    for (const corruption of corruptions) {
      await withTestDatabase(async (database) => {
        const key = await newKey();
        await withStore(database, key, (store) => commitInitial(store));
        await withClient(database, (sql) => sql.unsafe(corruption));
        await withStore(database, key, async (store) => {
          let called = false;
          const result = await store.withAccount(accountKey, window, async () => {
            called = true;
          });
          expect({ corruption, result }).toEqual({ corruption, result: { kind: 'failed', reason: 'stateUnreadable' } });
          expect(called).toBe(false);
        });
        await withClient(database, async (sql) => expect((await counts(sql))?.runs).toBe(1));
      });
    }
  });

  test('the stored session ciphertext never contains the session text', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store) => {
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState([first], 'fixture-session-secret'), delivery([first]));
            return 'ok';
          }),
        ).toBe('ok');
        await withClient(database, async (sql) => {
          const bytes = await sessionBytes(sql);
          expect(bytes.length).toBeGreaterThan(0);
          expect(bytes.includes('fixture-session-secret')).toBe(false);
        });
        expect(await store.withLogin(loginKey, (tx) => tx.saveSession('third-session'))).toBe('saved');
        await withClient(database, async (sql) => expect((await sessionBytes(sql)).includes('third-session')).toBe(false));
      });
    });
  });

  test('a session of an unknown format version gives sessionFormatUnknown, and resetAuth keeps it byte-identical', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, (store) => commitInitial(store));
      await withClient(database, (sql) => sql`update bank_logins set session_ciphertext = set_byte(session_ciphertext, 0, 2)`);
      const before = await withClient(database, sessionBytes);
      expect(before[0]).toBe(2);
      for (const sessionKey of [key, await newKey()]) {
        await withStore(database, sessionKey, async (store) => {
          let called = false;
          const result = await store.withAccount(accountKey, window, async () => {
            called = true;
          });
          expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'sessionFormatUnknown' });
          expect(called).toBe(false);
          expect(await store.resetAuth(loginKey)).toEqual({ kind: 'failed', reason: 'sessionFormatUnknown' });
        });
      }
      expect((await withClient(database, sessionBytes)).equals(before)).toBe(true);
      await withClient(database, async (sql) => expect((await counts(sql))?.runs).toBe(1));
    });
  });

  test('resetAuth with discardSession discards a session of an unknown format and keeps bookings, checkpoint and balance', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, (store) => commitInitial(store));
      await withClient(
        database,
        (sql) => sql`update bank_logins set session_ciphertext = set_byte(session_ciphertext, 0, 2), auth_halted = true`,
      );
      const kept = (sql: SQL) =>
        Promise.all([
          sql`select * from bookings order by id`,
          sql`select * from balance_snapshots order by id`,
          sql`select account_id, window_from, window_to, through from sync_state`,
          sql`select * from sync_runs order by id`,
        ]);
      const before = await withClient(database, kept);
      await withStore(database, key, async (store) => {
        expect(await store.resetAuth(loginKey, { discardSession: true })).toEqual({ kind: 'reset' });
      });
      expect(await withClient(database, kept)).toEqual(before);
      await withClient(database, async (sql) => {
        expect(await sql`select session_ciphertext, auth_halted from bank_logins`).toEqual([
          { session_ciphertext: null, auth_halted: false },
        ]);
        expect((await counts(sql))?.runs).toBe(1);
      });
      await withStore(database, key, async (store) => {
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual({
          ...committedState([first, second, third]),
          session: null,
        });
      });
    });
  });

  test('a session ciphertext moved to another login gives sessionUnreadable', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      const otherKey = 'other-store-account';
      const db = openDatabase(database);
      try {
        const own = new PostgresAccountStore(db, key, account);
        const other = new PostgresAccountStore(db, key, {
          ...account,
          accountKey: otherKey,
          bankCode: otherLogin,
          iban: 'DE02120300000000202051',
        });
        await commitInitial(own, [first]);
        const otherFirst = { ...first, id: stateDigest(['booking-id', otherKey, first.matchKey, 1]) };
        expect(
          await other.withAccount(otherKey, window, (tx) =>
            tx.commit(committedState([otherFirst], 'other-session'), delivery([otherFirst])),
          ),
        ).toBeUndefined();
        expect(await other.withAccount(otherKey, window, async (tx) => tx.state.session)).toBe('other-session');
        await withClient(
          database,
          (sql) => sql`update bank_logins set session_ciphertext = (select l.session_ciphertext from bank_logins l
            where l.login_key = ${loginKey}) where login_key = ${otherLogin}`,
        );
        expect(await other.withAccount(otherKey, window, async () => 'ran')).toEqual({ kind: 'failed', reason: 'sessionUnreadable' });
        expect(await own.withAccount(accountKey, window, async (tx) => tx.state.session)).toBe('fixture-session');
      } finally {
        await closeDatabase(db);
      }
    });
  });
});

describe.skipIf(!databaseAvailable)('PostgreSQL account store login identities', () => {
  test('a store not built for an existing login creates its login row, a store for an existing login never does', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withLoginStore(database, key, async (store) => {
        expect(await store.withLogin(loginKey, async () => 'ran')).toBe('ran');
      });
      expect(await withClient(database, (sql) => sql`select login_key from bank_logins`)).toEqual([{ login_key: loginKey }]);
      await withClient(database, async (sql) => {
        await sql`delete from account_access`;
        await sql`delete from accounts`;
        await sql`delete from bank_logins`;
      });
      const existing: LoginIdentity = { loginKey, bankCode: loginKey, existing: true };
      await withLoginStore(
        database,
        key,
        async (store) => {
          expect(await store.withLogin(loginKey, async () => 'ran')).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
          expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        },
        [account],
        existing,
      );
      expect(await withClient(database, (sql) => sql`select count(*)::int as n from bank_logins`)).toEqual([{ n: 0 }]);
    });
  });

  test('a UUID login key with its own bank code reads and commits like the bank-code key', async () => {
    const login = { loginKey: crypto.randomUUID(), bankCode: '50010517' };
    await withTestDatabase(async (database) => {
      await withLoginStore(
        database,
        await newKey(),
        async (store) => {
          expect(await store.withLogin(login.loginKey, async (tx) => tx.state)).toEqual({ authHalted: false, session: null });
          expect(await store.withLogin(loginKey, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
          await commitInitial(store, [first]);
        },
        [account],
        login,
      );
      await withClient(database, async (sql) => {
        expect(await sql`select login_key, bank_code from bank_logins`).toEqual([{ login_key: login.loginKey, bank_code: '50010517' }]);
        expect(
          await sql`select accounts.account_key, sync_state.through::text as through from accounts
            join bank_logins on bank_logins.id = accounts.login_id
            join sync_state on sync_state.account_id = accounts.id
            where bank_logins.login_key = ${login.loginKey}`,
        ).toEqual([{ account_key: accountKey, through: window.to }]);
      });
    });
  });

  test('the bank-code login key keeps working without an identity', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store) => {
        expect(await store.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: false, session: null });
        await commitInitial(store, [first]);
      });
      await withClient(database, async (sql) => {
        expect(await sql`select login_key, bank_code from bank_logins`).toEqual([{ login_key: loginKey, bank_code: loginKey }]);
        expect(await sql`select account_key from accounts order by account_key`).toEqual([
          { account_key: accountKey },
          { account_key: 'store-test-second' },
        ]);
      });
    });
  });

  test('a login identity that disagrees with its accounts or with the stored login writes nothing', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      const invalid = { kind: 'failed', reason: 'invalidProfile' } as const;
      await withLoginStore(
        database,
        key,
        async (store) => {
          expect({
            account: await store.withAccount(accountKey, window, async () => 'ran'),
            login: await store.withLogin(loginKey, async () => 'ran'),
            reset: await store.resetAuth(loginKey),
            recovery: await store.recoverInterruptedRun(loginKey, acknowledge),
          }).toEqual({ account: invalid, login: invalid, reset: invalid, recovery: invalid });
        },
        [account],
        { loginKey: ' ', bankCode: '50010517' },
      );
      const foreign = { loginKey: crypto.randomUUID(), bankCode: otherLogin };
      await withLoginStore(
        database,
        key,
        async (store) => {
          expect(await store.withLogin(foreign.loginKey, async () => 'ran')).toEqual(invalid);
          expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual(invalid);
        },
        [account],
        foreign,
      );
      const stored = { loginKey: crypto.randomUUID(), bankCode: '50010517' };
      await withClient(
        database,
        (sql) => sql`insert into bank_logins (login_key, bank_code, updated_at) values (${stored.loginKey}, ${otherLogin}, now())`,
      );
      await withLoginStore(
        database,
        key,
        async (store) => {
          const mismatch = { kind: 'failed', reason: 'accountKeyMismatch' } as const;
          expect(await store.withLogin(stored.loginKey, async () => 'ran')).toEqual(mismatch);
          expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual(mismatch);
        },
        [account],
        stored,
      );
      await withClient(database, async (sql) => {
        expect(await sql`select login_key, bank_code from bank_logins`).toEqual([{ login_key: stored.loginKey, bank_code: otherLogin }]);
        expect(await sql`select count(*)::int as n from accounts`).toEqual([{ n: 0 }]);
      });
    });
  });

  test('an account row moved to another login of the same bank gives accountKeyMismatch', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withLoginStore(database, key, (store) => commitInitial(store, [first]), [account]);
      const moved = { loginKey: crypto.randomUUID(), bankCode: loginKey };
      await withLoginStore(database, key, (store) => store.withLogin(moved.loginKey, async () => undefined).then(() => {}), [], moved);
      await withClient(
        database,
        (sql) =>
          sql`update accounts set login_id = (select id from bank_logins where login_key = ${moved.loginKey}) where account_key = ${accountKey}`,
      );
      await withLoginStore(
        database,
        key,
        async (store) => {
          expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
        },
        [account],
      );
      await withClient(database, async (sql) => expect((await counts(sql))?.runs).toBe(1));
    });
  });
});
