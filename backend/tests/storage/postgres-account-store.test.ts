import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { SQL } from 'bun';
import { eq } from 'drizzle-orm';
import type { AccountState, AccountTransaction, CommittedState, Delivery, StoredBooking } from '../../src/banking/account-store';
import type { LoginIdentity } from '../../src/banking/account-store-checks';
import { ValidationError } from '../../src/banking/fints/checks';
import type { Booking, ReadAccount } from '../../src/banking/fints/types';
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
  balanceEvidence,
  big,
  booking,
  committedState,
  counts,
  delivery,
  first,
  halt,
  loginKey,
  newKey,
  rejectionOf,
  second,
  secondAccount,
  secondFirst,
  secondKey,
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
const purchase: Booking = {
  entryStatus: 'booked',
  bookingDate: '2026-01-11',
  valueDate: '2026-01-12',
  amountMinor: -155n,
  currency: 'EUR',
};

function closingReader(bookings: readonly Booking[], closingMinor: bigint): ReadAccount {
  return async (request) => ({
    kind: 'complete',
    bookings,
    pending: [],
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
  };
}

function withCommitted(state: AccountState, patch: Partial<CommittedState>): AccountState {
  if (!state.committed) throw new Error('no committed state');
  return { ...state, committed: { ...state.committed, ...patch } };
}

async function commitInitial(store: PostgresAccountStore, rows = [first, second, third]) {
  expect(
    await store.withAccount(accountKey, window, async (tx) => {
      await tx.commit(committedState(rows), delivery(rows));
      return 'committed';
    }),
  ).toBe('committed');
}

async function crash(database: DatabaseSettings, store: PostgresAccountStore, key = accountKey) {
  return store.withAccount(key, window, async () => {
    const terminated = await withClient(
      database,
      (sql) => sql`select pg_terminate_backend(pid, 5000) as ok from (select distinct pid from pg_locks
        where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())) held`,
    );
    expect(terminated).toEqual([{ ok: true }]);
    return 'survived';
  });
}

test('the store sets transaction_timeout only where the server knows the setting', () => {
  const source = readFileSync(new URL('../../src/storage/postgres-account-store.ts', import.meta.url), 'utf8');
  const guarded = "select set_config('transaction_timeout', '0', true) from pg_settings where name = 'transaction_timeout'";
  expect(source).toContain(guarded);
  expect(source.split(guarded).join('').replaceAll('idle_in_transaction_session_timeout', '')).not.toContain('transaction_timeout');
});

test('the store bounds an idle held transaction at ten minutes instead of disabling the limit', () => {
  const source = readFileSync(new URL('../../src/storage/postgres-account-store.ts', import.meta.url), 'utf8');
  const settings = source.match(/idle_in_transaction_session_timeout[^`]*/g);
  expect(settings).toEqual(["idle_in_transaction_session_timeout = '10min'"]);
});

describe.skipIf(!databaseAvailable)('PostgresAccountStore', () => {
  test('a commit writes bookings, a balance snapshot, the state and the finished run in one transaction', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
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

  test('a complete sync writes one closing balance row with its run, the window end, the amount and the currency', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const result = await syncAccount(store, readWindow, closingReader([purchase], -big));
        expect(result).toMatchObject({ kind: 'complete', closingBalance: { day: window.to, amountMinor: -big, currency: 'EUR' } });
        await withClient(database, async (sql) => {
          expect(
            await sql`select c.sync_run_id = r.id as same_run, c.day = r.window_to as window_end, c.day::text as day,
              c.amount_minor::text as amount, c.currency, a.account_key
              from closing_balances c join sync_runs r on r.id = c.sync_run_id join accounts a on a.id = c.account_id`,
          ).toEqual([
            { same_run: true, window_end: true, day: window.to, amount: '-9007199254740993', currency: 'EUR', account_key: accountKey },
          ]);
          expect(await sql`select result from sync_runs`).toEqual([{ result: 'complete' }]);
        });
      });
    });
  });

  test('a sync whose closing insert fails returns deliveryFailed and writes no booking, snapshot or closing row', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        expect(await syncAccount(store, readWindow, closingReader([purchase], 1n))).toMatchObject({ kind: 'complete' });
        await withClient(database, async (sql) => {
          const before = await storedState(sql);
          await sql`create function refuse_closing() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`;
          await sql`create trigger refuse_closing before insert on closing_balances for each row execute function refuse_closing()`;
          const later = { ...purchase, bookingDate: '2026-01-20', valueDate: '2026-01-20' };
          expectSafeDiagnostic(await syncAccount(store, readWindow, closingReader([purchase, later], 2n))).toEqual({
            kind: 'deliveryFailed',
            reason: 'deliveryFailed',
          });
          const after = await storedState(sql);
          expect(after).toEqual({ ...before, counts: { bookings: 1, snapshots: 1, states: 1, runs: 2, open: 0 } });
          expect(before.counts).toEqual({ bookings: 1, snapshots: 1, states: 1, runs: 1, open: 0 });
          expect(await sql`select result from sync_runs order by id`).toEqual([{ result: 'complete' }, { result: 'rejected' }]);
        });
      });
    });
  });

  test('a delivery whose closing day is not the run window end is refused and saves nothing', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        await commitInitial(store, [first, second]);
        const rows = [first, second, third];
        const commitClosing = (day: string) =>
          store.withAccount(accountKey, window, (tx) =>
            rejectionOf(tx.commit(committedState(rows), { ...delivery(rows), closingBalance: { day, amountMinor: big, currency: 'EUR' } })),
          );
        await withClient(database, async (sql) => {
          const before = await storedState(sql);
          expect(await commitClosing('2026-01-30')).toEqual({ reason: 'stateWriteFailed', message: '' });
          expect(before.counts).toEqual({ bookings: 2, snapshots: 1, states: 1, runs: 1, open: 0 });
          expect(await storedState(sql)).toEqual({ ...before, counts: { bookings: 2, snapshots: 1, states: 1, runs: 2, open: 0 } });
          expect(before.closings).toEqual([]);
          expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first, second]));
          expect(await commitClosing(window.to)).toBe('resolved');
          expect(await sql`select day::text as day from closing_balances`).toEqual([{ day: window.to }]);
          expect(await sql`select result from sync_runs order by id`).toEqual([
            { result: 'complete' },
            { result: 'rejected' },
            { result: 'noChange' },
            { result: 'complete' },
          ]);
        });
      });
    });
  });

  test('the live check store creates its login row, a store for an existing login never does', async () => {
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

  test('a run without a commit is finished as noChange', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        expect(await store.withAccount(accountKey, window, async () => 'read only')).toBe('read only');
        await withClient(database, async (sql) => {
          expect(await sql`select result, finished_at is not null as finished from sync_runs`).toEqual([
            { result: 'noChange', finished: true },
          ]);
        });
      });
    });
  });

  test('a run without a commit stores the fixed reason the op returned', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const value = { kind: 'incomplete', reason: 'windowSkipsCheckpoint' } as const;
        expect(await store.withAccount(accountKey, window, async () => value)).toEqual(value);
        await withClient(database, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'noChange', reason: 'windowSkipsCheckpoint' }]);
        });
      });
    });
  });

  test('a run whose op returns an unknown reason stores no reason', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        expect(await store.withAccount(accountKey, window, async () => ({ kind: 'x', reason: 'notAReason' }))).toEqual({
          kind: 'x',
          reason: 'notAReason',
        });
        await withClient(database, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'noChange', reason: null }]);
        });
      });
    });
  });

  test('a rejected commit stores the reason the op returned', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        await commitInitial(store, [first, second]);
        const clash = { ...booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }), matchKey: first.matchKey };
        const result = await store.withAccount(accountKey, window, async (tx) => {
          await rejectionOf(tx.commit(committedState([first, second, third, clash], 'fixture-session-new'), delivery([third, clash])));
          return { kind: 'deliveryFailed', reason: 'deliveryFailed' } as const;
        });
        expect(result).toEqual({ kind: 'deliveryFailed', reason: 'deliveryFailed' });
        await withClient(database, async (sql) => {
          expect(await sql`select result, reason from sync_runs order by id`).toEqual([
            { result: 'complete', reason: null },
            { result: 'rejected', reason: 'deliveryFailed' },
          ]);
        });
      });
    });
  });

  test('a committed run stores no reason', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState([first]), delivery([first]));
            return { kind: 'incomplete', reason: 'windowSkipsCheckpoint' } as const;
          }),
        ).toEqual({ kind: 'incomplete', reason: 'windowSkipsCheckpoint' });
        await withClient(database, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'complete', reason: null }]);
        });
      });
    });
  });

  test('a run that commits only state stores the fixed reason the op returned', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const value = { kind: 'authHalted', reason: 'loginRejected' } as const;
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit({ ...tx.state, authHalted: true });
            return value;
          }),
        ).toEqual(value);
        await withClient(database, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'stateUpdated', reason: 'loginRejected' }]);
          expect(await sql`select auth_halted from bank_logins`).toEqual([{ auth_halted: true }]);
        });
      });
    });
  });

  test('a run that commits only state without a reason stores no reason', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit({ ...tx.state, authHalted: true });
            return { kind: 'authHalted' } as const;
          }),
        ).toEqual({ kind: 'authHalted' });
        await withClient(database, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'stateUpdated', reason: null }]);
          expect(await sql`select auth_halted from bank_logins`).toEqual([{ auth_halted: true }]);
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

  test('a newest balance snapshot in another currency than the account gives stateUnreadable without starting a run', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, (store) => commitInitial(store));
      await withClient(
        database,
        (sql) => sql`update balance_snapshots set currency = 'USD' where id = (select max(id) from balance_snapshots)`,
      );
      await withStore(database, key, async (store) => {
        let called = false;
        const result = await store.withAccount(accountKey, window, async () => {
          called = true;
        });
        expect(result).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        expect(called).toBe(false);
      });
      await withClient(database, async (sql) => expect((await counts(sql))?.runs).toBe(1));
    });
  });

  test('committed rows, occurrences, digests, balance and session round-trip, and later commits keep first sight', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
        await commitInitial(store);
      });
      await withStore(database, key, async (store) => {
        const changed = { ...second, description: 'shop changed', textDigest: stateDigest(['text', null, 'shop changed']) };
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            expect(tx.state).toEqual(committedState([first, second, third]));
            await tx.commit(committedState([first, changed, third]), delivery([first, changed, third], 0));
            return 'again';
          }),
        ).toBe('again');
        expect(await store.withAccount(accountKey, window, async ({ state }) => state)).toEqual(committedState([first, changed, third]));
        await withClient(database, async (sql) => {
          const rows = await sql`select description, first_seen_run, last_seen_run from bookings where id = ${second.id}`;
          expect(rows).toEqual([{ description: 'shop changed', first_seen_run: '1', last_seen_run: '2' }]);
          expect((await counts(sql))?.snapshots).toBe(2);
        });
      });
    });
  });

  test('a delivery without a balance keeps the latest snapshot and adds none', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        await commitInitial(store, [first, third]);
        const outcome = await store.withAccount(accountKey, window, async (tx) => {
          await tx.commit(committedState([first, second, third]), { bookings: [second], added: 1 });
          return 'committed';
        });
        expect(outcome).toBe('committed');
        expect(await store.withAccount(accountKey, null, async ({ state }) => state)).toEqual(committedState([first, second, third]));
        await withClient(database, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 3, snapshots: 1, states: 1, runs: 2, open: 0 });
        });
      });
    });
  });

  test('a delivery without a balance is rejected while no balance is saved', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const outcome = await store.withAccount(accountKey, window, (tx) =>
          tx.commit(committedState([first]), { bookings: [first], added: 1 }).then(
            () => 'committed',
            () => 'rejected',
          ),
        );
        expect(outcome).toBe('rejected');
        await withClient(database, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 0, snapshots: 0, states: 0, runs: 1, open: 0 });
        });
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

  test('the stored session ciphertext does not contain the session text', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState([first], 'fixture-session-secret'), delivery([first]));
            return 'ok';
          }),
        ).toBe('ok');
      });
      await withClient(database, async (sql) => {
        const [row]: { session_ciphertext: Uint8Array }[] = await sql`select session_ciphertext from bank_logins`;
        const bytes = Buffer.from(row?.session_ciphertext ?? new Uint8Array());
        expect(bytes.length).toBeGreaterThan(0);
        expect(bytes.includes('fixture-session-secret')).toBe(false);
      });
    });
  });

  test('a different session key gives sessionUnreadable without starting a run', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), (store) => commitInitial(store));
      await withStore(database, await newKey(), async (store) => {
        let called = false;
        const result = await store.withAccount(accountKey, window, async () => {
          called = true;
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'sessionUnreadable' });
        expect(called).toBe(false);
      });
      await withClient(database, async (sql) => expect((await counts(sql))?.runs).toBe(1));
    });
  });

  test('a session of an unknown format version gives sessionFormatUnknown, and resetAuth keeps it byte-identical', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, (store) => commitInitial(store));
      const ciphertext = (sql: SQL) =>
        sql`select session_ciphertext from bank_logins`.then((rows: { session_ciphertext: Uint8Array }[]) =>
          Buffer.from(rows[0]?.session_ciphertext ?? new Uint8Array()),
        );
      await withClient(database, (sql) => sql`update bank_logins set session_ciphertext = set_byte(session_ciphertext, 0, 2)`);
      const before = await withClient(database, ciphertext);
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
      expect((await withClient(database, ciphertext)).equals(before)).toBe(true);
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

  test('resetAuth with discardSession also discards a readable session, and plain resetAuth keeps it', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
        await commitInitial(store);
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
        expect(await store.withAccount(accountKey, null, async (tx) => tx.state.session)).toBe('fixture-session');
        expect(await store.resetAuth(loginKey, { discardSession: true })).toEqual({ kind: 'reset' });
        expect(await store.withAccount(accountKey, null, async (tx) => tx.state)).toEqual({
          ...committedState([first, second, third]),
          session: null,
        });
        expect(await store.resetAuth(loginKey, { discardSession: true })).toEqual({ kind: 'reset' });
      });
      await withClient(database, async (sql) =>
        expect(await counts(sql)).toEqual({ bookings: 3, snapshots: 1, states: 1, runs: 1, open: 0 }),
      );
    });
  });

  test('a booking the database rejects rolls the whole commit back, commit rejects, and the run finishes as rejected', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
        await commitInitial(store, [first, second]);
        const clash = { ...booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }), matchKey: first.matchKey };
        let rejection: unknown;
        const result = await store.withAccount(accountKey, window, async (tx) => {
          rejection = await rejectionOf(
            tx.commit(committedState([first, second, third, clash], 'fixture-session-new'), delivery([third, clash])),
          );
          return 'returned';
        });
        expect(rejection).toMatchObject({ reason: 'stateWriteFailed', message: '' });
        expect(result).toBe('returned');
        await withClient(database, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 1, states: 1, runs: 2, open: 0 });
          expect(await sql`select id from bookings order by occurrence`).toEqual([{ id: first.id }, { id: second.id }]);
          expect(await sql`select result from sync_runs order by id`).toEqual([{ result: 'complete' }, { result: 'rejected' }]);
        });
      });
      await withStore(database, key, async (store) => {
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first, second]));
      });
    });
  });

  test('a rejection the op did not wait for fails the run and requires recovery', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
        const result = await store.withAccount(accountKey, window, async (tx) => {
          void tx.commit(committedState([first]), delivery([first, third])).catch(() => {});
          return 'returned early';
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
        await withClient(database, async (sql) =>
          expect(await counts(sql)).toEqual({ bookings: 0, snapshots: 0, states: 0, runs: 1, open: 1 }),
        );
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
      });
    });
  });

  test('a commit on a lost connection fails the run after the op finished and requires recovery', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
        await commitInitial(store, [first]);
        let rejection: unknown;
        const result = await store.withAccount(accountKey, window, async (tx) => {
          await withClient(
            database,
            (sql) => sql`select pg_terminate_backend(pid, 5000) from pg_locks
              where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`,
          );
          rejection = await rejectionOf(tx.commit(committedState([first, third]), delivery([first, third])));
          return 'returned';
        });
        expect(rejection).toMatchObject({ reason: 'stateWriteFailed', message: '' });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
      });
      await withStore(database, key, async (store) => {
        expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({
          kind: 'recoveryRequired',
          reason: 'interruptedRun',
        });
      });
      await withClient(database, async (sql) =>
        expect(await counts(sql)).toEqual({ bookings: 1, snapshots: 1, states: 1, runs: 2, open: 1 }),
      );
    });
  });

  test('invalid delivered bookings are rejected before anything is written', async () => {
    const cases: [string, StoredBooking][] = [
      ['currency EURO', booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }, 'EURO')],
      ['another currency', booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }, 'USD')],
      ['pending', { ...third, entryStatus: 'pending' } as unknown as StoredBooking],
      ['bad booking date', { ...third, bookingDate: '2026-02-30' }],
      ['bad value date', { ...third, valueDate: '20260105' }],
      ['occurrence 0', { ...third, occurrence: 0 }],
      ['fractional occurrence', { ...third, occurrence: 1.5 }],
      ['bad id', { ...third, id: 'x' }],
      ['bad match key', { ...third, matchKey: 'x' }],
      ['bad text digest', { ...third, textDigest: 'X'.repeat(64) }],
      ['bad reference digest', { ...third, referenceDigest: '' }],
      ['number amount', { ...third, amountMinor: 5 as unknown as bigint }],
    ];
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        for (const [, invalid] of cases) {
          const rejection = await store.withAccount(accountKey, window, (tx) =>
            rejectionOf(tx.commit(committedState([invalid]), delivery([invalid]))),
          );
          expect(rejection).toEqual({ reason: 'stateWriteFailed', message: '' });
          await withClient(database, async (sql) => {
            expect(await counts(sql)).toMatchObject({ bookings: 0, snapshots: 0, states: 0, open: 0 });
          });
        }
      });
    });
  });

  test('a commit that does not match what the store reads back is rejected and leaves the account usable', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      const fourth = booking({ bookingDate: '2026-01-21', amountMinor: 7n, occurrence: 1 });
      const otherBalance = { ...balance, amountMinor: 1n };
      const mismatches: [string, (state: AccountState) => [AccountState, Delivery?]][] = [
        ['committed without delivery on a fresh account', () => [committedState([first])]],
        ['empty rows with a delivery', () => [committedState([]), delivery([first])]],
        ['rows naming an undelivered booking', () => [committedState([first, fourth]), delivery([first])]],
        ['rows missing a delivered booking', () => [committedState([first]), delivery([first, fourth])]],
        ['wrong occurrence digest', () => [committedState([{ ...first, textDigest: third.textDigest }]), delivery([first])]],
        ['balance not the delivered one', () => [committedState([first]), { ...delivery([first]), balance: otherBalance }]],
        [
          'date-only balance time',
          () => [
            withCommitted(committedState([first]), { balance: { ...balanceEvidence, observedAt: '2026-01-31' } }),
            { ...delivery([first]), balance: { ...balance, observedAt: '2026-01-31' } },
          ],
        ],
      ];
      await withStore(database, key, async (store) => {
        for (const [, build] of mismatches) {
          const outcome = await store.withAccount(accountKey, window, (tx) => {
            const [next, sent] = build(tx.state);
            return rejectionOf(tx.commit(next, sent));
          });
          expect(outcome).toEqual({ reason: 'stateWriteFailed', message: '' });
          await withClient(database, async (sql) => {
            expect(await counts(sql)).toMatchObject({ bookings: 0, snapshots: 0, states: 0, open: 0 });
          });
        }
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual({
          authHalted: false,
          session: null,
          committed: null,
        });
        await commitInitial(store, [first]);
        const changed = await store.withAccount(accountKey, window, (tx) =>
          rejectionOf(tx.commit(withCommitted(committedState([first]), { through: '2026-02-28' }))),
        );
        expect(changed).toEqual({ reason: 'stateWriteFailed', message: '' });
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first]));
        const halted = await store.withAccount(accountKey, window, async (tx) => {
          await tx.commit({ ...tx.state, authHalted: true });
          return tx.state;
        });
        expect(halted).toEqual(committedState([first]));
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
      });
    });
  });

  test('a commit with rows in another order than the store reads them is accepted', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const state = committedState([first, second, third]);
        const reversed = withCommitted(state, { rows: [...(state.committed?.rows ?? [])].reverse() });
        const result = await store.withAccount(accountKey, window, async (tx) => {
          await tx.commit(reversed, delivery([second, third, first]));
          return 'ok';
        });
        expect(result).toBe('ok');
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(state);
      });
    });
  });

  test('a second store on another connection gets busy immediately while the lock is held', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (holder) => {
        await withStore(database, await newKey(), async (other) => {
          let release = () => {};
          const held = new Promise<void>((resolve) => {
            release = resolve;
          });
          let entered = () => {};
          const inside = new Promise<void>((resolve) => {
            entered = resolve;
          });
          const holding = holder.withAccount(accountKey, window, async () => {
            entered();
            await held;
            return 'held';
          });
          await inside;
          let called = false;
          const started = performance.now();
          const busy = await other.withAccount(accountKey, window, async () => {
            called = true;
          });
          const recovery = await other.recoverInterruptedRun(loginKey, acknowledge);
          const reset = await other.resetAuth(loginKey);
          const elapsed = performance.now() - started;
          release();
          expect(await holding).toBe('held');
          expect(busy).toEqual({ kind: 'busy' });
          expect(recovery).toEqual({ kind: 'busy' });
          expect(reset).toEqual({ kind: 'busy' });
          expect(called).toBe(false);
          expect(elapsed).toBeLessThan(2000);
          await withClient(database, async (sql) => expect((await counts(sql))?.runs).toBe(1));
        });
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

  test('recover then resetAuth restores reads', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
        await commitInitial(store);
        await crash(database, store);
      });
      await withStore(database, key, async (store) => {
        const missing = { acknowledgeUnknownOutcome: false } as unknown as typeof acknowledge;
        expect(await store.recoverInterruptedRun(loginKey, missing)).toEqual({
          kind: 'failed',
          reason: 'recoveryAcknowledgementRequired',
        });
        expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'recovered' });
        expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'notNeeded' });
        const halted = await store.withAccount(accountKey, window, async (tx: AccountTransaction) => tx.state);
        expect(halted).toEqual({ ...committedState([first, second, third]), authHalted: true });
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
        const restored = await store.withAccount(accountKey, window, async (tx) => tx.state);
        expect(restored).toEqual({ ...committedState([first, second, third]), session: null });
      });
      await withClient(database, async (sql) => {
        const runs = await sql`select result from sync_runs order by id`;
        expect(runs).toEqual([{ result: 'complete' }, { result: 'interrupted' }, { result: 'noChange' }, { result: 'noChange' }]);
        expect((await counts(sql))?.open).toBe(0);
      });
    });
  });

  test('another account key or a conflicting account row gives accountKeyMismatch', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
        expect(await store.withAccount('another-account', window, async () => 'ran')).toEqual({
          kind: 'failed',
          reason: 'accountKeyMismatch',
        });
        expect(await store.resetAuth('another-account')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
        expect(await store.recoverInterruptedRun('another-account', acknowledge)).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
        expect(await store.withAccount(' ', window, async () => 'ran')).toEqual({ kind: 'failed', reason: 'invalidWindow' });
        expect(await store.withAccount(accountKey, { from: '2026-02-01', to: '2026-01-01' }, async () => 'ran')).toEqual({
          kind: 'failed',
          reason: 'invalidWindow',
        });
        await commitInitial(store);
      });
      const db = openDatabase(database);
      try {
        const store = new PostgresAccountStore(db, key, { ...account, iban: 'DE89370400440532013000' });
        expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('stored evidence that breaks the committed rules gives stateUnreadable', async () => {
    const corruptions = [
      `update bookings set occurrence = 3 where occurrence = 2`,
      `update bookings set occurrence = 0 where occurrence = 1 and booking_date = '2026-01-05'`,
      `update bookings set text_digest = 'not a digest' where occurrence = 2`,
      `update bookings set reference_digest = upper(reference_digest) where reference_digest is not null`,
      `update bookings set match_key = 'short' where booking_date = '2026-01-05'`,
      `update bookings set booking_date = '2026-02-15' where booking_date = '2026-01-05'`,
      `update bookings set booking_date = '2026-01-12' where occurrence = 2`,
      `update balance_snapshots set currency = 'eur'`,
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
      });
    }
  });

  test('a session ciphertext moved to another login gives sessionUnreadable', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      const otherKey = 'other-store-account';
      const otherLogin = '12030000';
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

  test.each([
    ['a plain error', () => new Error('private op text'), 'stateWriteFailed'],
    ['accountKeyMismatch', () => new ValidationError('accountKeyMismatch'), 'accountKeyMismatch'],
    ['stateUnreadable', () => new ValidationError('stateUnreadable'), 'stateUnreadable'],
    ['sessionUnreadable', () => new ValidationError('sessionUnreadable'), 'sessionUnreadable'],
    ['sessionFormatUnknown', () => new ValidationError('sessionFormatUnknown'), 'sessionFormatUnknown'],
    ['another fixed reason', () => new ValidationError('transportFailed'), 'stateWriteFailed'],
  ] as const)('an op that throws %s fails with the store reason and leaves the run open', async (_name, error, reason) => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const result = await store.withAccount(accountKey, window, async () => {
          throw error();
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason });
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
      });
    });
  });

  test('a delivered booking with a known ID updates only its text, digests and last-seen run', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        await commitInitial(store, [first]);
        const changed = { ...first, amountMinor: 1n, valueDate: '2026-01-20', description: 'edited text' };
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState([first]), delivery([changed], 0));
            return 'committed';
          }),
        ).toBe('committed');
        await withClient(database, async (sql) => {
          const rows = await sql`select amount_minor::text as amount, value_date::text as value, description, first_seen_run::text as first,
            last_seen_run::text as last from bookings`;
          expect(rows).toEqual([{ amount: '-155', value: '2026-01-11', description: 'edited text', first: '1', last: '2' }]);
        });
      });
    });
  });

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

  test('an op that throws rolls back its commit and leaves recoveryRequired', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withStore(database, key, async (store) => {
        const result = await store.withAccount(accountKey, window, async (tx) => {
          await tx.commit(committedState([first]), delivery([first]));
          throw new Error('op failed with private text');
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
        await withClient(database, async (sql) =>
          expect(await counts(sql)).toEqual({ bookings: 0, snapshots: 0, states: 0, runs: 1, open: 1 }),
        );
      });
      await withStore(database, key, async (store) => {
        expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({
          kind: 'recoveryRequired',
          reason: 'interruptedRun',
        });
      });
    });
  });

  test('a second commit is rejected and the first one stands', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        const result = await store.withAccount(accountKey, window, async (tx) => {
          await tx.commit(committedState([first]), delivery([first]));
          return rejectionOf(tx.commit(committedState([first, third]), delivery([first, third])));
        });
        expect(result).toEqual({ reason: 'stateWriteFailed', message: '' });
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first]));
      });
    });
  });

  test('a commit after the op returned is rejected and the run finishes as noChange', async () => {
    await withTestDatabase(async (database) => {
      await withStore(database, await newKey(), async (store) => {
        let late: AccountTransaction['commit'] = async () => {};
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            late = tx.commit;
            return 'returned';
          }),
        ).toBe('returned');
        expect(await rejectionOf(late(committedState([first]), delivery([first])))).toEqual({ reason: 'stateWriteFailed', message: '' });
        await withClient(database, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 0, snapshots: 0, states: 0, runs: 1, open: 0 });
          expect(await sql`select result from sync_runs`).toEqual([{ result: 'noChange' }]);
        });
      });
    });
  });

  test('database errors map to fixed reasons without exception text', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase({ ...database, name: 'ft_missing_database' });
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

const otherLogin = '12030000';
const otherLoginAccount = { accountKey: 'store-test-other-login', bankCode: otherLogin, iban: 'DE02120300000000202051', currency: 'EUR' };

describe.skipIf(!databaseAvailable)('PostgresAccountStore login', () => {
  test('two accounts of one login share the auth halt and the session', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store) => {
        await commitInitial(store, [first]);
        expect(await store.withAccount(secondKey, null, async (tx) => tx.state)).toEqual({
          authHalted: false,
          session: 'fixture-session',
          committed: null,
        });
        expect(await halt(store, secondKey)).toBe('halted');
        expect(await store.withAccount(accountKey, null, async (tx) => tx.state)).toEqual({ ...committedState([first]), authHalted: true });
        expect(await store.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: true, session: 'fixture-session' });
        await withClient(database, async (sql) => {
          expect(await sql`select login_key, bank_code, auth_halted from bank_logins`).toEqual([
            { login_key: loginKey, bank_code: loginKey, auth_halted: true },
          ]);
          expect(await sql`select count(distinct login_id)::int as logins, count(*)::int as accounts from accounts`).toEqual([
            { logins: 1, accounts: 2 },
          ]);
        });
      });
    });
  });

  test('withLogin holds the login lock: another store is busy, the same store still runs its accounts', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (holder) => {
        await withLoginStore(database, await newKey(), async (other) => {
          let called = false;
          const result = await holder.withLogin(loginKey, async (tx) => {
            const seen = {
              account: await other.withAccount(secondKey, window, async () => {
                called = true;
              }),
              login: await other.withLogin(loginKey, async () => 'ran'),
              reset: await other.resetAuth(loginKey),
              recovery: await other.recoverInterruptedRun(loginKey, acknowledge),
            };
            await commitInitial(holder, [first]);
            const session = await holder.withAccount(secondKey, null, async (inner) => inner.state.session);
            return { seen, session, state: tx.state, interrupted: tx.interrupted };
          });
          expect(result).toEqual({
            seen: { account: { kind: 'busy' }, login: { kind: 'busy' }, reset: { kind: 'busy' }, recovery: { kind: 'busy' } },
            session: 'fixture-session',
            state: { authHalted: false, session: null },
            interrupted: false,
          });
          expect(called).toBe(false);
          await withClient(database, async (sql) => expect(await counts(sql)).toMatchObject({ runs: 1, open: 0 }));
        });
      });
    });
  });

  test('interrupted is true when any account of the login has an unfinished run', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withLoginStore(database, key, async (store) => {
        await commitInitial(store, [first]);
        expect(await store.withLogin(loginKey, async (tx) => tx.interrupted)).toBe(false);
        expectSafeDiagnostic((await crash(database, store, secondKey)) as { kind: string }).toEqual({
          kind: 'failed',
          reason: 'stateWriteFailed',
        });
      });
      await withLoginStore(database, key, async (store) => {
        expect(await store.withLogin(loginKey, async (tx) => tx.interrupted)).toBe(true);
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
      });
      await withLoginStore(
        database,
        key,
        async (store) => {
          expect(await store.withLogin(loginKey, async (tx) => tx.interrupted)).toBe(true);
        },
        [],
        { loginKey, bankCode: loginKey },
      );
    });
  });

  test('saveSession returns halted after an account transaction set the halt, otherwise saves the session', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store) => {
        const refused = await store.withLogin(loginKey, async (tx) => {
          expect(await halt(store, accountKey)).toBe('halted');
          return tx.saveSession('fresh-session');
        });
        expect(refused).toBe('halted');
        expect(await store.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: true, session: null });
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
        expect(await store.withLogin(loginKey, (tx) => tx.saveSession('fresh-session'))).toBe('saved');
        expect(await store.withAccount(secondKey, null, async (tx) => tx.state)).toEqual({
          authHalted: false,
          session: 'fresh-session',
          committed: null,
        });
        const twice = await store.withLogin(loginKey, async (tx) => {
          await tx.saveSession('third-session');
          return rejectionOf(tx.commit({ authHalted: true, session: null }));
        });
        expect(twice).toEqual({ reason: 'stateWriteFailed', message: '' });
        expect(await store.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: false, session: 'third-session' });
        await withClient(database, async (sql) => {
          const [row]: { session_ciphertext: Uint8Array }[] = await sql`select session_ciphertext from bank_logins`;
          expect(Buffer.from(row?.session_ciphertext ?? new Uint8Array()).includes('third-session')).toBe(false);
        });
      });
    });
  });

  test('a login commit is single-use, checked and rolled back when the op throws', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store) => {
        const invalid = await store.withLogin(loginKey, (tx) =>
          rejectionOf(tx.commit({ authHalted: 'yes', session: null } as unknown as { authHalted: boolean; session: null })),
        );
        expect(invalid).toEqual({ reason: 'stateWriteFailed', message: '' });
        const thrown = await store.withLogin(loginKey, async (tx) => {
          await tx.commit({ authHalted: true, session: 'login-session' });
          throw new Error('private op text');
        });
        expectSafeDiagnostic(thrown as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
        expect(await store.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: false, session: null });
        expect(
          await store.withLogin(loginKey, async (tx) => {
            await tx.commit({ authHalted: true, session: 'login-session' });
            return rejectionOf(tx.commit({ authHalted: false, session: null }));
          }),
        ).toEqual({ reason: 'stateWriteFailed', message: '' });
        expect(await store.withAccount(accountKey, null, async (tx) => tx.state)).toEqual({
          authHalted: true,
          session: 'login-session',
          committed: null,
        });
      });
    });
  });

  test('recoverInterruptedRun closes the unfinished runs of every account of the login and halts the login', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withLoginStore(database, key, async (store) => {
        expect(await store.withLogin(loginKey, async () => 'accounts stored')).toBe('accounts stored');
        await commitInitial(store, [first]);
        await crash(database, store, accountKey);
      });
      await withClient(
        database,
        (sql) => sql`insert into sync_runs (account_id, started_at, window_from, window_to)
          select id, now(), ${window.from}, ${window.to} from accounts where account_key = ${secondKey}`,
      );
      await withLoginStore(database, key, async (store) => {
        expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'recovered' });
        expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'notNeeded' });
        expect(await store.withAccount(accountKey, null, async (tx) => tx.state)).toEqual({ ...committedState([first]), authHalted: true });
        expect(await store.withAccount(secondKey, null, async (tx) => tx.state.authHalted)).toBe(true);
      });
      await withClient(database, async (sql) => {
        expect(await sql`select result from sync_runs order by id`).toEqual([
          { result: 'complete' },
          { result: 'interrupted' },
          { result: 'interrupted' },
        ]);
        expect(await sql`select auth_halted from bank_logins`).toEqual([{ auth_halted: true }]);
      });
    });
  });

  test('resetAuth works per login and leaves another login halted', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withLoginStore(database, key, async (store) => {
        await withLoginStore(
          database,
          key,
          async (other) => {
            await commitInitial(store, [first]);
            expect(await halt(store, secondKey)).toBe('halted');
            expect(await halt(other, otherLoginAccount.accountKey)).toBe('halted');
            expect(await store.resetAuth(otherLogin)).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
            expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
            expect(await store.withAccount(accountKey, null, async (tx) => tx.state)).toEqual({
              ...committedState([first]),
              session: null,
            });
            expect(await store.withAccount(secondKey, null, async (tx) => tx.state.authHalted)).toBe(false);
            expect(await other.withAccount(otherLoginAccount.accountKey, null, async (tx) => tx.state.authHalted)).toBe(true);
          },
          [otherLoginAccount],
        );
      });
    });
  });

  test('a new session key gives sessionUnreadable for every account of the login until one resetAuth clears it', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store) => {
        await commitInitial(store, [first]);
        expect(
          await store.withAccount(secondKey, window, async (tx) => {
            await tx.commit({ ...committedState([secondFirst]), authHalted: false }, delivery([secondFirst]));
            return 'committed';
          }),
        ).toBe('committed');
      });
      await withLoginStore(database, await newKey(), async (store) => {
        for (const key of [accountKey, secondKey]) {
          expectSafeDiagnostic((await store.withAccount(key, window, async () => 'ran')) as { kind: string }).toEqual({
            kind: 'failed',
            reason: 'sessionUnreadable',
          });
        }
        expect(await store.withLogin(loginKey, async () => 'ran')).toEqual({ kind: 'failed', reason: 'sessionUnreadable' });
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
        expect(await store.withAccount(accountKey, null, async (tx) => tx.state)).toEqual({ ...committedState([first]), session: null });
        expect(await store.withAccount(secondKey, null, async (tx) => tx.state)).toEqual({
          ...committedState([secondFirst]),
          session: null,
        });
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
      });
      await withClient(database, async (sql) => {
        expect(await sql`select session_ciphertext, auth_halted from bank_logins`).toEqual([
          { session_ciphertext: null, auth_halted: false },
        ]);
        expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 2, states: 2, runs: 2, open: 0 });
      });
    });
  });

  test('constructor misuse gives invalidProfile for every operation and writes nothing', async () => {
    const misuses: [string, readonly (typeof account)[], LoginIdentity | undefined][] = [
      ['duplicate account keys', [account, { ...secondAccount, accountKey }], undefined],
      ['mixed bank codes', [account, otherLoginAccount], undefined],
      ['login bank code differs from the accounts', [account], { loginKey: otherLogin, bankCode: otherLogin }],
      ['empty list without a login bank code', [], undefined],
      ['malformed login bank code', [], { loginKey: '5001051', bankCode: '5001051' }],
      ['blank login key', [account], { loginKey: ' ', bankCode: '50010517' }],
    ];
    await withTestDatabase(async (database) => {
      const key = await newKey();
      const db = openDatabase(database);
      try {
        for (const [name, accounts, login] of misuses) {
          const store = new PostgresAccountStore(db, key, accounts, login);
          const outcomes = {
            account: await store.withAccount(accountKey, window, async () => 'ran'),
            login: await store.withLogin(loginKey, async () => 'ran'),
            reset: await store.resetAuth(loginKey),
            recovery: await store.recoverInterruptedRun(loginKey, acknowledge),
          };
          const invalid = { kind: 'failed', reason: 'invalidProfile' } as const;
          expect({ name, outcomes }).toEqual({ name, outcomes: { account: invalid, login: invalid, reset: invalid, recovery: invalid } });
        }
      } finally {
        await closeDatabase(db);
      }
      await withClient(database, async (sql) => {
        expect(
          await sql`select (select count(*)::int from bank_logins) as logins, (select count(*)::int from accounts) as accounts`,
        ).toEqual([{ logins: 0, accounts: 0 }]);
      });
    });
  });

  test('an empty account list with a login bank code allows only the login operations', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(
        database,
        await newKey(),
        async (store) => {
          expect(await store.withLogin(loginKey, async (tx) => ({ state: tx.state, interrupted: tx.interrupted }))).toEqual({
            state: { authHalted: false, session: null },
            interrupted: false,
          });
          expect(await store.withLogin(otherLogin, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
          expect(await store.recoverInterruptedRun(otherLogin, acknowledge)).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
          expect(await store.withLogin(' ', async () => 'ran')).toEqual({ kind: 'failed', reason: 'invalidWindow' });
          expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
          expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'notNeeded' });
          expect(await store.withAccount(accountKey, null, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
        },
        [],
        { loginKey, bankCode: loginKey },
      );
      await withClient(database, async (sql) => {
        expect(await sql`select login_key, bank_code from bank_logins`).toEqual([{ login_key: loginKey, bank_code: loginKey }]);
        expect(await sql`select count(*)::int as n from accounts`).toEqual([{ n: 0 }]);
      });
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

  test('a login identity whose bank code differs from an account bank code is invalidProfile', async () => {
    const login = { loginKey: crypto.randomUUID(), bankCode: otherLogin };
    await withTestDatabase(async (database) => {
      await withLoginStore(
        database,
        await newKey(),
        async (store) => {
          const invalid = { kind: 'failed', reason: 'invalidProfile' } as const;
          expect(await store.withLogin(login.loginKey, async () => 'ran')).toEqual(invalid);
          expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual(invalid);
        },
        [account],
        login,
      );
      await withClient(database, async (sql) => {
        expect(
          await sql`select (select count(*)::int from bank_logins) as logins, (select count(*)::int from accounts) as accounts`,
        ).toEqual([{ logins: 0, accounts: 0 }]);
      });
    });
  });

  test('a stored login whose bank code differs from the identity bank code gives accountKeyMismatch and writes no account', async () => {
    const login = { loginKey: crypto.randomUUID(), bankCode: '50010517' };
    await withTestDatabase(async (database) => {
      await withClient(
        database,
        (sql) => sql`insert into bank_logins (login_key, bank_code, updated_at) values (${login.loginKey}, ${otherLogin}, now())`,
      );
      await withLoginStore(
        database,
        await newKey(),
        async (store) => {
          const mismatch = { kind: 'failed', reason: 'accountKeyMismatch' } as const;
          expect(await store.withLogin(login.loginKey, async () => 'ran')).toEqual(mismatch);
          expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual(mismatch);
        },
        [account],
        login,
      );
      await withClient(database, async (sql) => {
        expect(await sql`select login_key, bank_code from bank_logins`).toEqual([{ login_key: login.loginKey, bank_code: otherLogin }]);
        expect(await sql`select count(*)::int as n from accounts`).toEqual([{ n: 0 }]);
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
          { account_key: secondKey },
        ]);
      });
    });
  });

  test('a stored account that belongs to another login gives accountKeyMismatch', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withLoginStore(database, key, (store) => commitInitial(store, [first]), [account]);
      await withLoginStore(database, key, (store) => store.withLogin(otherLogin, async () => undefined).then(() => {}), [
        otherLoginAccount,
      ]);
      await withClient(
        database,
        (sql) =>
          sql`update accounts set login_id = (select id from bank_logins where login_key = ${otherLogin}) where account_key = ${accountKey}`,
      );
      await withLoginStore(
        database,
        key,
        async (store) => {
          expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
        },
        [account],
      );
    });
  });

  test('a new account key for an IBAN another account of the login already has gives accountKeyMismatch and writes nothing', async () => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withLoginStore(database, key, (store) => commitInitial(store, [first]), [account]);
      const renamed = { ...account, accountKey: 'store-test-renamed' };
      let called = false;
      await withLoginStore(
        database,
        key,
        async (store) => {
          const outcomes = {
            account: await store.withAccount(renamed.accountKey, window, async () => {
              called = true;
            }),
            login: await store.withLogin(loginKey, async () => {
              called = true;
            }),
          };
          const mismatch = { kind: 'failed', reason: 'accountKeyMismatch' } as const;
          expect(outcomes).toEqual({ account: mismatch, login: mismatch });
        },
        [renamed],
      );
      expect(called).toBe(false);
      await withClient(database, async (sql) => {
        expect(await sql`select account_key from accounts`).toEqual([{ account_key: accountKey }]);
        expect(await counts(sql)).toEqual({ bookings: 1, snapshots: 1, states: 1, runs: 1, open: 0 });
      });
    });
  });

  test.each([
    [
      'an open login journal',
      async (_database: DatabaseSettings, store: PostgresAccountStore) => {
        await store.withLogin(loginKey, async (tx) => {
          await tx.openJournal();
          throw new Error('synthetic crash after the bank call');
        });
      },
    ],
    [
      'an unfinished run of another account',
      (database: DatabaseSettings, store: PostgresAccountStore) => crash(database, store, secondKey).then(() => {}),
    ],
  ] as const)('withAccount outside a login op returns recoveryRequired after %s without calling the op', async (_name, interrupt) => {
    await withTestDatabase(async (database) => {
      const key = await newKey();
      await withLoginStore(database, key, (store) => interrupt(database, store));
      await withLoginStore(database, key, async (store) => {
        let called = false;
        const result = await store.withAccount(accountKey, window, async () => {
          called = true;
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
        expect(called).toBe(false);
      });
      await withClient(database, async (sql) => {
        const runs: { account_key: string }[] = await sql`select account_key from sync_runs join accounts on accounts.id = account_id`;
        expect(runs.filter((run) => run.account_key === accountKey)).toEqual([]);
      });
    });
  });

  test('a lost login transaction stops the next account before its transaction and keeps the first checkpoint', async () => {
    await withTestDatabase(async (database) => {
      await withLoginStore(database, await newKey(), async (store) => {
        let called = false;
        let next: unknown = 'not started';
        await store.withLogin(loginKey, async () => {
          await commitInitial(store, [first]);
          await withClient(
            database,
            (sql) => sql`select pg_terminate_backend(pid, 5000) from pg_locks
              where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`,
          );
          next = await store.withAccount(secondKey, window, async () => {
            called = true;
            return 'read';
          });
        });
        expect({ next, called }).toEqual({ next: { kind: 'failed', reason: 'stateWriteFailed' }, called: false });
      });
      await withClient(database, async (sql) => {
        expect(await counts(sql)).toEqual({ bookings: 1, snapshots: 1, states: 1, runs: 1, open: 0 });
        expect(await sql`select account_key, through::text from sync_state join accounts on accounts.id = account_id`).toEqual([
          { account_key: accountKey, through: window.to },
        ]);
      });
    });
  });
});
