import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { SQL } from 'bun';
import { asc, eq } from 'drizzle-orm';
import type { AccountState, AccountTransaction, CommittedState, Delivery, StoredBooking } from '../src/banking/account-store';
import { ValidationError } from '../src/banking/fints/checks';
import type { BookedBalance, PendingEntry } from '../src/banking/fints/types';
import { stateDigest } from '../src/banking/state-values';
import { closeDatabase, type Database, openDatabase } from '../src/storage/database';
import { PostgresAccountStore } from '../src/storage/postgres-account-store';
import { balanceSnapshots, bookings, pendingBookings } from '../src/storage/schema';
import { parseSessionKey } from '../src/storage/session-cipher';
import { expectSafeDiagnostic } from './fixtures/reason-privacy';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const accountKey = 'store-test-account';
const loginKey = '50010517';
const account = { accountKey, bankCode: '50010517', iban: 'DE02500105170000000000', currency: 'EUR' };
const window = { from: '2026-01-01', to: '2026-01-31' } as const;
const acknowledge = { acknowledgeUnknownOutcome: true } as const;
const big = 9_007_199_254_740_993n;

async function newKey(): Promise<CryptoKey> {
  const key = await parseSessionKey(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'));
  if (!key) throw new Error('no key');
  return key;
}

function booking(
  input: { bookingDate: string; amountMinor: bigint; occurrence: number; description?: string; bankReference?: string },
  currency = 'EUR',
): StoredBooking {
  const { bookingDate, amountMinor, occurrence, description, bankReference } = input;
  const matchKey = stateDigest(['booking', bookingDate, bookingDate, amountMinor.toString(), currency]);
  return {
    id: stateDigest(['booking-id', accountKey, matchKey, occurrence]),
    bookingDate,
    valueDate: bookingDate,
    amountMinor,
    currency,
    entryStatus: 'booked',
    ...(description === undefined ? {} : { description }),
    ...(bankReference === undefined ? {} : { bankReference }),
    matchKey,
    occurrence,
    textDigest: stateDigest(['text', bankReference ?? null, description ?? null]),
    referenceDigest: bankReference ? stateDigest(['reference', bankReference]) : null,
  };
}

const balance: BookedBalance = { kind: 'booked', amountMinor: big, currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' };

function evidence(rows: readonly StoredBooking[]) {
  const groups = new Map<string, { date: string; key: string; occurrences: { text: string; reference: string | null }[] }>();
  for (const row of [...rows].sort((a, b) => a.occurrence - b.occurrence)) {
    const group = groups.get(row.matchKey) ?? { date: row.bookingDate, key: row.matchKey, occurrences: [] };
    group.occurrences.push({ text: row.textDigest, reference: row.referenceDigest });
    groups.set(row.matchKey, group);
  }
  return [...groups.values()].sort((a, b) => (a.date === b.date ? (a.key < b.key ? -1 : 1) : a.date < b.date ? -1 : 1));
}

const balanceEvidence = { amountMinor: balance.amountMinor.toString(), currency: balance.currency, observedAt: balance.observedAt };

function withCommitted(state: AccountState, patch: Partial<CommittedState>): AccountState {
  if (!state.committed) throw new Error('no committed state');
  return { ...state, committed: { ...state.committed, ...patch } };
}

function committedState(rows: readonly StoredBooking[], session = 'fixture-session'): AccountState {
  return {
    authHalted: false,
    session,
    committed: {
      window,
      through: window.to,
      rows: evidence(rows),
      balance: balanceEvidence,
    },
  };
}

function delivery(rows: readonly StoredBooking[], added = rows.length): Delivery {
  return { bookings: rows, balance, added };
}

const first = booking({ bookingDate: '2026-01-11', amountMinor: -155n, occurrence: 1, description: 'shop', bankReference: 'ref-1' });
const second = booking({ bookingDate: '2026-01-11', amountMinor: -155n, occurrence: 2, description: 'shop' });
const third = booking({ bookingDate: '2026-01-05', amountMinor: big, occurrence: 1, description: 'salary' });

async function withStore(url: string, key: CryptoKey, run: (store: PostgresAccountStore, db: Database) => Promise<void>) {
  const db = openDatabase(url);
  try {
    await run(new PostgresAccountStore(db, key, account), db);
  } finally {
    await closeDatabase(db);
  }
}

async function withClient<R>(url: string, run: (sql: SQL) => Promise<R>): Promise<R> {
  const sql = new SQL(url);
  try {
    return await run(sql);
  } finally {
    await sql.close();
  }
}

async function rejectionOf(promise: Promise<void>): Promise<unknown> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof Error ? { reason: (error as { reason?: unknown }).reason, message: error.message } : error;
  }
}

async function counts(sql: SQL) {
  const [row]: { bookings: number; snapshots: number; states: number; runs: number; open: number }[] = await sql`
    select (select count(*)::int from bookings) as bookings,
      (select count(*)::int from balance_snapshots) as snapshots,
      (select count(*)::int from sync_state) as states,
      (select count(*)::int from sync_runs) as runs,
      (select count(*)::int from sync_runs where finished_at is null) as open`;
  return row;
}

async function commitInitial(store: PostgresAccountStore, rows = [first, second, third]) {
  expect(
    await store.withAccount(accountKey, window, async (tx) => {
      await tx.commit(committedState(rows), delivery(rows));
      return 'committed';
    }),
  ).toBe('committed');
}

async function crash(url: string, store: PostgresAccountStore, key = accountKey) {
  return store.withAccount(key, window, async () => {
    const terminated = await withClient(
      url,
      (sql) => sql`select pg_terminate_backend(pid, 5000) as ok from (select distinct pid from pg_locks
        where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())) held`,
    );
    expect(terminated).toEqual([{ ok: true }]);
    return 'survived';
  });
}

test('the store sets transaction_timeout only where the server knows the setting', () => {
  const source = readFileSync(new URL('../src/storage/postgres-account-store.ts', import.meta.url), 'utf8');
  const guarded = "select set_config('transaction_timeout', '0', true) from pg_settings where name = 'transaction_timeout'";
  expect(source).toContain(guarded);
  expect(source.split(guarded).join('').replaceAll('idle_in_transaction_session_timeout', '')).not.toContain('transaction_timeout');
});

test('the store bounds an idle held transaction at ten minutes instead of disabling the limit', () => {
  const source = readFileSync(new URL('../src/storage/postgres-account-store.ts', import.meta.url), 'utf8');
  const settings = source.match(/idle_in_transaction_session_timeout[^`]*/g);
  expect(settings).toEqual(["idle_in_transaction_session_timeout = '10min'"]);
});

describe.skipIf(!databaseAvailable)('PostgresAccountStore', () => {
  test('a commit writes bookings, a balance snapshot, the state and the finished run in one transaction', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
        await withClient(url, async (sql) => {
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

  test('a run without a commit is finished as noChange', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        expect(await store.withAccount(accountKey, window, async () => 'read only')).toBe('read only');
        await withClient(url, async (sql) => {
          expect(await sql`select result, finished_at is not null as finished from sync_runs`).toEqual([
            { result: 'noChange', finished: true },
          ]);
        });
      });
    });
  });

  test('a run without a commit stores the fixed reason the op returned', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        const value = { kind: 'incomplete', reason: 'windowSkipsCheckpoint' } as const;
        expect(await store.withAccount(accountKey, window, async () => value)).toEqual(value);
        await withClient(url, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'noChange', reason: 'windowSkipsCheckpoint' }]);
        });
      });
    });
  });

  test('a run whose op returns an unknown reason stores no reason', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        expect(await store.withAccount(accountKey, window, async () => ({ kind: 'x', reason: 'notAReason' }))).toEqual({
          kind: 'x',
          reason: 'notAReason',
        });
        await withClient(url, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'noChange', reason: null }]);
        });
      });
    });
  });

  test('a rejected commit stores the reason the op returned', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        await commitInitial(store, [first, second]);
        const clash = { ...booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }), matchKey: first.matchKey };
        const result = await store.withAccount(accountKey, window, async (tx) => {
          await rejectionOf(tx.commit(committedState([first, second, third, clash], 'fixture-session-new'), delivery([third, clash])));
          return { kind: 'deliveryFailed', reason: 'deliveryFailed' } as const;
        });
        expect(result).toEqual({ kind: 'deliveryFailed', reason: 'deliveryFailed' });
        await withClient(url, async (sql) => {
          expect(await sql`select result, reason from sync_runs order by id`).toEqual([
            { result: 'complete', reason: null },
            { result: 'rejected', reason: 'deliveryFailed' },
          ]);
        });
      });
    });
  });

  test('a committed run stores no reason', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState([first]), delivery([first]));
            return { kind: 'incomplete', reason: 'windowSkipsCheckpoint' } as const;
          }),
        ).toEqual({ kind: 'incomplete', reason: 'windowSkipsCheckpoint' });
        await withClient(url, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'complete', reason: null }]);
        });
      });
    });
  });

  test('a run that commits only state stores the fixed reason the op returned', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        const value = { kind: 'authHalted', reason: 'loginRejected' } as const;
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit({ ...tx.state, authHalted: true });
            return value;
          }),
        ).toEqual(value);
        await withClient(url, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'stateUpdated', reason: 'loginRejected' }]);
          expect(await sql`select auth_halted from bank_logins`).toEqual([{ auth_halted: true }]);
        });
      });
    });
  });

  test('a run that commits only state without a reason stores no reason', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit({ ...tx.state, authHalted: true });
            return { kind: 'authHalted' } as const;
          }),
        ).toEqual({ kind: 'authHalted' });
        await withClient(url, async (sql) => {
          expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'stateUpdated', reason: null }]);
          expect(await sql`select auth_halted from bank_logins`).toEqual([{ auth_halted: true }]);
        });
      });
    });
  });

  test('a run whose reason cannot be saved keeps the committed auth halt', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        await sql`create function refuse_reason() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`;
        await sql`create trigger refuse_reason before update of reason on sync_runs for each row when (old.finished_at is not null) execute function refuse_reason()`;
      });
      await withStore(url, await newKey(), async (store) => {
        const value = { kind: 'authHalted', reason: 'loginRejected' } as const;
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit({ ...tx.state, authHalted: true });
            return value;
          }),
        ).toEqual(value);
      });
      await withClient(url, async (sql) => {
        expect(await sql`select result, reason from sync_runs`).toEqual([{ result: 'stateUpdated', reason: null }]);
        expect(await sql`select auth_halted from bank_logins`).toEqual([{ auth_halted: true }]);
        await sql`drop trigger refuse_reason on sync_runs`;
        await sql`drop function refuse_reason`;
      });
    });
  });

  test('a newest balance snapshot in another currency than the account gives stateUnreadable without starting a run', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, (store) => commitInitial(store));
      await withClient(url, (sql) => sql`update balance_snapshots set currency = 'USD' where id = (select max(id) from balance_snapshots)`);
      await withStore(url, key, async (store) => {
        let called = false;
        const result = await store.withAccount(accountKey, window, async () => {
          called = true;
        });
        expect(result).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        expect(called).toBe(false);
      });
      await withClient(url, async (sql) => expect((await counts(sql))?.runs).toBe(1));
    });
  });

  test('committed rows, occurrences, digests, balance and session round-trip, and later commits keep first sight', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
        await commitInitial(store);
      });
      await withStore(url, key, async (store) => {
        const changed = { ...second, description: 'shop changed', textDigest: stateDigest(['text', null, 'shop changed']) };
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            expect(tx.state).toEqual(committedState([first, second, third]));
            await tx.commit(committedState([first, changed, third]), delivery([first, changed, third], 0));
            return 'again';
          }),
        ).toBe('again');
        expect(await store.withAccount(accountKey, window, async ({ state }) => state)).toEqual(committedState([first, changed, third]));
        await withClient(url, async (sql) => {
          const rows = await sql`select description, first_seen_run, last_seen_run from bookings where id = ${second.id}`;
          expect(rows).toEqual([{ description: 'shop changed', first_seen_run: '1', last_seen_run: '2' }]);
          expect((await counts(sql))?.snapshots).toBe(2);
        });
      });
    });
  });

  test('a delivery without a balance keeps the latest snapshot and adds none', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        await commitInitial(store, [first, third]);
        const outcome = await store.withAccount(accountKey, window, async (tx) => {
          await tx.commit(committedState([first, second, third]), { bookings: [second], added: 1 });
          return 'committed';
        });
        expect(outcome).toBe('committed');
        expect(await store.withAccount(accountKey, null, async ({ state }) => state)).toEqual(committedState([first, second, third]));
        await withClient(url, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 3, snapshots: 1, states: 1, runs: 2, open: 0 });
        });
      });
    });
  });

  test('a delivery without a balance is rejected while no balance is saved', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        const outcome = await store.withAccount(accountKey, window, (tx) =>
          tx.commit(committedState([first]), { bookings: [first], added: 1 }).then(
            () => 'committed',
            () => 'rejected',
          ),
        );
        expect(outcome).toBe('rejected');
        await withClient(url, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 0, snapshots: 0, states: 0, runs: 1, open: 0 });
        });
      });
    });
  });

  test('amount 9007199254740993n round-trips exactly through the store', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store, db) => {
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
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState([first], 'fixture-session-secret'), delivery([first]));
            return 'ok';
          }),
        ).toBe('ok');
      });
      await withClient(url, async (sql) => {
        const [row]: { session_ciphertext: Uint8Array }[] = await sql`select session_ciphertext from bank_logins`;
        const bytes = Buffer.from(row?.session_ciphertext ?? new Uint8Array());
        expect(bytes.length).toBeGreaterThan(0);
        expect(bytes.includes('fixture-session-secret')).toBe(false);
      });
    });
  });

  test('a different session key gives sessionUnreadable without starting a run', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), (store) => commitInitial(store));
      await withStore(url, await newKey(), async (store) => {
        let called = false;
        const result = await store.withAccount(accountKey, window, async () => {
          called = true;
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'sessionUnreadable' });
        expect(called).toBe(false);
      });
      await withClient(url, async (sql) => expect((await counts(sql))?.runs).toBe(1));
    });
  });

  test('a session of an unknown format version gives sessionFormatUnknown, and resetAuth keeps it byte-identical', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, (store) => commitInitial(store));
      const ciphertext = (sql: SQL) =>
        sql`select session_ciphertext from bank_logins`.then((rows: { session_ciphertext: Uint8Array }[]) =>
          Buffer.from(rows[0]?.session_ciphertext ?? new Uint8Array()),
        );
      await withClient(url, (sql) => sql`update bank_logins set session_ciphertext = set_byte(session_ciphertext, 0, 2)`);
      const before = await withClient(url, ciphertext);
      expect(before[0]).toBe(2);
      for (const sessionKey of [key, await newKey()]) {
        await withStore(url, sessionKey, async (store) => {
          let called = false;
          const result = await store.withAccount(accountKey, window, async () => {
            called = true;
          });
          expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'sessionFormatUnknown' });
          expect(called).toBe(false);
          expect(await store.resetAuth(loginKey)).toEqual({ kind: 'failed', reason: 'sessionFormatUnknown' });
        });
      }
      expect((await withClient(url, ciphertext)).equals(before)).toBe(true);
      await withClient(url, async (sql) => expect((await counts(sql))?.runs).toBe(1));
    });
  });

  test('resetAuth with discardSession discards a session of an unknown format and keeps bookings, checkpoint and balance', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, (store) => commitInitial(store));
      await withClient(
        url,
        (sql) => sql`update bank_logins set session_ciphertext = set_byte(session_ciphertext, 0, 2), auth_halted = true`,
      );
      const kept = (sql: SQL) =>
        Promise.all([
          sql`select * from bookings order by id`,
          sql`select * from balance_snapshots order by id`,
          sql`select account_id, window_from, window_to, through from sync_state`,
          sql`select * from sync_runs order by id`,
        ]);
      const before = await withClient(url, kept);
      await withStore(url, key, async (store) => {
        expect(await store.resetAuth(loginKey, { discardSession: true })).toEqual({ kind: 'reset' });
      });
      expect(await withClient(url, kept)).toEqual(before);
      await withClient(url, async (sql) => {
        expect(await sql`select session_ciphertext, auth_halted from bank_logins`).toEqual([
          { session_ciphertext: null, auth_halted: false },
        ]);
        expect((await counts(sql))?.runs).toBe(1);
      });
      await withStore(url, key, async (store) => {
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual({
          ...committedState([first, second, third]),
          session: null,
        });
      });
    });
  });

  test('resetAuth with discardSession also discards a readable session, and plain resetAuth keeps it', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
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
      await withClient(url, async (sql) => expect(await counts(sql)).toEqual({ bookings: 3, snapshots: 1, states: 1, runs: 1, open: 0 }));
    });
  });

  test('a booking the database rejects rolls the whole commit back, commit rejects, and the run finishes as rejected', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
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
        await withClient(url, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 1, states: 1, runs: 2, open: 0 });
          expect(await sql`select id from bookings order by occurrence`).toEqual([{ id: first.id }, { id: second.id }]);
          expect(await sql`select result from sync_runs order by id`).toEqual([{ result: 'complete' }, { result: 'rejected' }]);
        });
      });
      await withStore(url, key, async (store) => {
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first, second]));
      });
    });
  });

  test('a rejection the op did not wait for fails the run and requires recovery', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
        const result = await store.withAccount(accountKey, window, async (tx) => {
          void tx.commit(committedState([first]), delivery([first, third])).catch(() => {});
          return 'returned early';
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
        await withClient(url, async (sql) => expect(await counts(sql)).toEqual({ bookings: 0, snapshots: 0, states: 0, runs: 1, open: 1 }));
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
      });
    });
  });

  test('a commit on a lost connection fails the run after the op finished and requires recovery', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
        await commitInitial(store, [first]);
        let rejection: unknown;
        const result = await store.withAccount(accountKey, window, async (tx) => {
          await withClient(
            url,
            (sql) => sql`select pg_terminate_backend(pid, 5000) from pg_locks
              where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`,
          );
          rejection = await rejectionOf(tx.commit(committedState([first, third]), delivery([first, third])));
          return 'returned';
        });
        expect(rejection).toMatchObject({ reason: 'stateWriteFailed', message: '' });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
      });
      await withStore(url, key, async (store) => {
        expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({
          kind: 'recoveryRequired',
          reason: 'interruptedRun',
        });
      });
      await withClient(url, async (sql) => expect(await counts(sql)).toEqual({ bookings: 1, snapshots: 1, states: 1, runs: 2, open: 1 }));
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
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        for (const [, invalid] of cases) {
          const rejection = await store.withAccount(accountKey, window, (tx) =>
            rejectionOf(tx.commit(committedState([invalid]), delivery([invalid]))),
          );
          expect(rejection).toEqual({ reason: 'stateWriteFailed', message: '' });
          await withClient(url, async (sql) => {
            expect(await counts(sql)).toMatchObject({ bookings: 0, snapshots: 0, states: 0, open: 0 });
          });
        }
      });
    });
  });

  test('a commit that does not match what the store reads back is rejected and leaves the account usable', async () => {
    await withTestDatabase(async (url) => {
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
      await withStore(url, key, async (store) => {
        for (const [, build] of mismatches) {
          const outcome = await store.withAccount(accountKey, window, (tx) => {
            const [next, sent] = build(tx.state);
            return rejectionOf(tx.commit(next, sent));
          });
          expect(outcome).toEqual({ reason: 'stateWriteFailed', message: '' });
          await withClient(url, async (sql) => {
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
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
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
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (holder) => {
        await withStore(url, await newKey(), async (other) => {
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
          await withClient(url, async (sql) => expect((await counts(sql))?.runs).toBe(1));
        });
      });
    });
  });

  test('a crash inside the run gives recoveryRequired on the next call from a new connection', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
        await commitInitial(store);
        expectSafeDiagnostic((await crash(url, store)) as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
      });
      await withStore(url, key, async (store) => {
        let called = false;
        const result = await store.withAccount(accountKey, window, async () => {
          called = true;
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
        expect(called).toBe(false);
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
        expect(await store.resetAuth(loginKey, { discardSession: true })).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
      });
      await withClient(url, async (sql) => expect(await counts(sql)).toEqual({ bookings: 3, snapshots: 1, states: 1, runs: 2, open: 1 }));
    });
  });

  test('recover then resetAuth restores reads', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
        await commitInitial(store);
        await crash(url, store);
      });
      await withStore(url, key, async (store) => {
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
      await withClient(url, async (sql) => {
        const runs = await sql`select result from sync_runs order by id`;
        expect(runs).toEqual([{ result: 'complete' }, { result: 'interrupted' }, { result: 'noChange' }, { result: 'noChange' }]);
        expect((await counts(sql))?.open).toBe(0);
      });
    });
  });

  test('another account key or a conflicting account row gives accountKeyMismatch', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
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
      const db = openDatabase(url);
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
      await withTestDatabase(async (url) => {
        const key = await newKey();
        await withStore(url, key, (store) => commitInitial(store));
        await withClient(url, (sql) => sql.unsafe(corruption));
        await withStore(url, key, async (store) => {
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
    await withTestDatabase(async (url) => {
      const key = await newKey();
      const otherKey = 'other-store-account';
      const otherLogin = '12030000';
      const db = openDatabase(url);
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
          url,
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
      await withTestDatabase(async (url) => {
        await withClient(url, (sql) =>
          sql.unsafe(`alter database ${new URL(url).pathname.slice(1)} set default_transaction_isolation = '${isolation}'`),
        );
        await withStore(url, await newKey(), async (store) => {
          await commitInitial(store, [first]);
          expect(
            await store.withAccount(accountKey, window, async (tx) => {
              await tx.commit(committedState([first, third]), delivery([third], 1));
              return 'second read committed';
            }),
          ).toBe('second read committed');
          expect(await store.withAccount(accountKey, window, async () => 'no change')).toBe('no change');
        });
        await withClient(url, async (sql) => {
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
      await withTestDatabase(async (url) => {
        await withClient(url, (sql) => sql.unsafe(`alter database ${new URL(url).pathname.slice(1)} set ${setting} = '200ms'`));
        await withStore(url, await newKey(), async (store) => {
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
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        const result = await store.withAccount(accountKey, window, async () => {
          throw error();
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason });
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
      });
    });
  });

  test('a delivered booking with a known ID updates only its text, digests and last-seen run', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        await commitInitial(store, [first]);
        const changed = { ...first, amountMinor: 1n, valueDate: '2026-01-20', description: 'edited text' };
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState([first]), delivery([changed], 0));
            return 'committed';
          }),
        ).toBe('committed');
        await withClient(url, async (sql) => {
          const rows = await sql`select amount_minor::text as amount, value_date::text as value, description, first_seen_run::text as first,
            last_seen_run::text as last from bookings`;
          expect(rows).toEqual([{ amount: '-155', value: '2026-01-11', description: 'edited text', first: '1', last: '2' }]);
        });
      });
    });
  });

  test('a missing accounts row during the lock query gives stateUnreadable, not busy', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
        expect(await store.withAccount(accountKey, null, async () => 'ran')).toBe('ran');
        await withClient(url, (sql) => sql`delete from sync_state`);
        await withClient(url, (sql) => sql`delete from accounts`);
        expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        await withClient(url, (sql) => sql`delete from bank_logins`);
        expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
      });
    });
  });

  test('an op that throws rolls back its commit and leaves recoveryRequired', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
        const result = await store.withAccount(accountKey, window, async (tx) => {
          await tx.commit(committedState([first]), delivery([first]));
          throw new Error('op failed with private text');
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
        await withClient(url, async (sql) => expect(await counts(sql)).toEqual({ bookings: 0, snapshots: 0, states: 0, runs: 1, open: 1 }));
      });
      await withStore(url, key, async (store) => {
        expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({
          kind: 'recoveryRequired',
          reason: 'interruptedRun',
        });
      });
    });
  });

  test('a second commit is rejected and the first one stands', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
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
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store) => {
        let late: AccountTransaction['commit'] = async () => {};
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            late = tx.commit;
            return 'returned';
          }),
        ).toBe('returned');
        expect(await rejectionOf(late(committedState([first]), delivery([first])))).toEqual({ reason: 'stateWriteFailed', message: '' });
        await withClient(url, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 0, snapshots: 0, states: 0, runs: 1, open: 0 });
          expect(await sql`select result from sync_runs`).toEqual([{ result: 'noChange' }]);
        });
      });
    });
  });

  test('database errors map to fixed reasons without exception text', async () => {
    await withTestDatabase(async (url) => {
      const db = openDatabase(url.replace(/ft_test_[a-z0-9]+/, 'ft_missing_database'));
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

const secondKey = 'store-test-second';
const secondAccount = { ...account, accountKey: secondKey, iban: 'DE89370400440532013000' };
const otherLogin = '12030000';
const otherLoginAccount = { accountKey: 'store-test-other-login', bankCode: otherLogin, iban: 'DE02120300000000202051', currency: 'EUR' };
const secondFirst = { ...first, id: stateDigest(['booking-id', secondKey, first.matchKey, 1]) };

async function withLoginStore(
  url: string,
  key: CryptoKey,
  run: (store: PostgresAccountStore, db: Database) => Promise<void>,
  accounts: readonly (typeof account)[] = [account, secondAccount],
  loginBankCode?: string,
) {
  const db = openDatabase(url);
  try {
    await run(new PostgresAccountStore(db, key, accounts, loginBankCode), db);
  } finally {
    await closeDatabase(db);
  }
}

function halt(store: PostgresAccountStore, key: string) {
  return store.withAccount(key, null, async (tx) => {
    await tx.commit({ ...tx.state, authHalted: true });
    return 'halted';
  });
}

describe.skipIf(!databaseAvailable)('PostgresAccountStore login', () => {
  test('two accounts of one login share the auth halt and the session', async () => {
    await withTestDatabase(async (url) => {
      await withLoginStore(url, await newKey(), async (store) => {
        await commitInitial(store, [first]);
        expect(await store.withAccount(secondKey, null, async (tx) => tx.state)).toEqual({
          authHalted: false,
          session: 'fixture-session',
          committed: null,
        });
        expect(await halt(store, secondKey)).toBe('halted');
        expect(await store.withAccount(accountKey, null, async (tx) => tx.state)).toEqual({ ...committedState([first]), authHalted: true });
        expect(await store.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: true, session: 'fixture-session' });
        await withClient(url, async (sql) => {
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
    await withTestDatabase(async (url) => {
      await withLoginStore(url, await newKey(), async (holder) => {
        await withLoginStore(url, await newKey(), async (other) => {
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
          await withClient(url, async (sql) => expect(await counts(sql)).toMatchObject({ runs: 1, open: 0 }));
        });
      });
    });
  });

  test('interrupted is true when any account of the login has an unfinished run', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withLoginStore(url, key, async (store) => {
        await commitInitial(store, [first]);
        expect(await store.withLogin(loginKey, async (tx) => tx.interrupted)).toBe(false);
        expectSafeDiagnostic((await crash(url, store, secondKey)) as { kind: string }).toEqual({
          kind: 'failed',
          reason: 'stateWriteFailed',
        });
      });
      await withLoginStore(url, key, async (store) => {
        expect(await store.withLogin(loginKey, async (tx) => tx.interrupted)).toBe(true);
        expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
      });
      await withLoginStore(
        url,
        key,
        async (store) => {
          expect(await store.withLogin(loginKey, async (tx) => tx.interrupted)).toBe(true);
        },
        [],
        loginKey,
      );
    });
  });

  test('saveSession returns halted after an account transaction set the halt, otherwise saves the session', async () => {
    await withTestDatabase(async (url) => {
      await withLoginStore(url, await newKey(), async (store) => {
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
        await withClient(url, async (sql) => {
          const [row]: { session_ciphertext: Uint8Array }[] = await sql`select session_ciphertext from bank_logins`;
          expect(Buffer.from(row?.session_ciphertext ?? new Uint8Array()).includes('third-session')).toBe(false);
        });
      });
    });
  });

  test('a login commit is single-use, checked and rolled back when the op throws', async () => {
    await withTestDatabase(async (url) => {
      await withLoginStore(url, await newKey(), async (store) => {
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
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withLoginStore(url, key, async (store) => {
        expect(await store.withLogin(loginKey, async () => 'accounts stored')).toBe('accounts stored');
        await commitInitial(store, [first]);
        await crash(url, store, accountKey);
      });
      await withClient(
        url,
        (sql) => sql`insert into sync_runs (account_id, started_at, window_from, window_to)
          select id, now(), ${window.from}, ${window.to} from accounts where account_key = ${secondKey}`,
      );
      await withLoginStore(url, key, async (store) => {
        expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'recovered' });
        expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'notNeeded' });
        expect(await store.withAccount(accountKey, null, async (tx) => tx.state)).toEqual({ ...committedState([first]), authHalted: true });
        expect(await store.withAccount(secondKey, null, async (tx) => tx.state.authHalted)).toBe(true);
      });
      await withClient(url, async (sql) => {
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
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withLoginStore(url, key, async (store) => {
        await withLoginStore(
          url,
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
    await withTestDatabase(async (url) => {
      await withLoginStore(url, await newKey(), async (store) => {
        await commitInitial(store, [first]);
        expect(
          await store.withAccount(secondKey, window, async (tx) => {
            await tx.commit({ ...committedState([secondFirst]), authHalted: false }, delivery([secondFirst]));
            return 'committed';
          }),
        ).toBe('committed');
      });
      await withLoginStore(url, await newKey(), async (store) => {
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
      await withClient(url, async (sql) => {
        expect(await sql`select session_ciphertext, auth_halted from bank_logins`).toEqual([
          { session_ciphertext: null, auth_halted: false },
        ]);
        expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 2, states: 2, runs: 2, open: 0 });
      });
    });
  });

  test('constructor misuse gives invalidProfile for every operation and writes nothing', async () => {
    const misuses: [string, readonly (typeof account)[], string | undefined][] = [
      ['duplicate account keys', [account, { ...secondAccount, accountKey }], undefined],
      ['mixed bank codes', [account, otherLoginAccount], undefined],
      ['login bank code differs from the accounts', [account], otherLogin],
      ['empty list without a login bank code', [], undefined],
      ['malformed login bank code', [], '5001051'],
    ];
    await withTestDatabase(async (url) => {
      const key = await newKey();
      const db = openDatabase(url);
      try {
        for (const [name, accounts, loginBankCode] of misuses) {
          const store = new PostgresAccountStore(db, key, accounts, loginBankCode);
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
      await withClient(url, async (sql) => {
        expect(
          await sql`select (select count(*)::int from bank_logins) as logins, (select count(*)::int from accounts) as accounts`,
        ).toEqual([{ logins: 0, accounts: 0 }]);
      });
    });
  });

  test('an empty account list with a login bank code allows only the login operations', async () => {
    await withTestDatabase(async (url) => {
      await withLoginStore(
        url,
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
        loginKey,
      );
      await withClient(url, async (sql) => {
        expect(await sql`select login_key, bank_code from bank_logins`).toEqual([{ login_key: loginKey, bank_code: loginKey }]);
        expect(await sql`select count(*)::int as n from accounts`).toEqual([{ n: 0 }]);
      });
    });
  });

  test('a stored account that belongs to another login gives accountKeyMismatch', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withLoginStore(url, key, (store) => commitInitial(store, [first]), [account]);
      await withLoginStore(url, key, (store) => store.withLogin(otherLogin, async () => undefined).then(() => {}), [otherLoginAccount]);
      await withClient(
        url,
        (sql) =>
          sql`update accounts set login_id = (select id from bank_logins where login_key = ${otherLogin}) where account_key = ${accountKey}`,
      );
      await withLoginStore(
        url,
        key,
        async (store) => {
          expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
        },
        [account],
      );
    });
  });

  test('a new account key for an IBAN another account of the login already has gives accountKeyMismatch and writes nothing', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withLoginStore(url, key, (store) => commitInitial(store, [first]), [account]);
      const renamed = { ...account, accountKey: 'store-test-renamed' };
      let called = false;
      await withLoginStore(
        url,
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
      await withClient(url, async (sql) => {
        expect(await sql`select account_key from accounts`).toEqual([{ account_key: accountKey }]);
        expect(await counts(sql)).toEqual({ bookings: 1, snapshots: 1, states: 1, runs: 1, open: 0 });
      });
    });
  });

  test.each([
    [
      'an open login journal',
      async (_url: string, store: PostgresAccountStore) => {
        await store.withLogin(loginKey, async (tx) => {
          await tx.openJournal();
          throw new Error('synthetic crash after the bank call');
        });
      },
    ],
    ['an unfinished run of another account', (url: string, store: PostgresAccountStore) => crash(url, store, secondKey).then(() => {})],
  ] as const)('withAccount outside a login op returns recoveryRequired after %s without calling the op', async (_name, interrupt) => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withLoginStore(url, key, (store) => interrupt(url, store));
      await withLoginStore(url, key, async (store) => {
        let called = false;
        const result = await store.withAccount(accountKey, window, async () => {
          called = true;
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
        expect(called).toBe(false);
      });
      await withClient(url, async (sql) => {
        const runs: { account_key: string }[] = await sql`select account_key from sync_runs join accounts on accounts.id = account_id`;
        expect(runs.filter((run) => run.account_key === accountKey)).toEqual([]);
      });
    });
  });

  test('a lost login transaction stops the next account before its transaction and keeps the first checkpoint', async () => {
    await withTestDatabase(async (url) => {
      await withLoginStore(url, await newKey(), async (store) => {
        let called = false;
        let next: unknown = 'not started';
        await store.withLogin(loginKey, async () => {
          await commitInitial(store, [first]);
          await withClient(
            url,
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
      await withClient(url, async (sql) => {
        expect(await counts(sql)).toEqual({ bookings: 1, snapshots: 1, states: 1, runs: 1, open: 0 });
        expect(await sql`select account_key, through::text from sync_state join accounts on accounts.id = account_id`).toEqual([
          { account_key: accountKey, through: window.to },
        ]);
      });
    });
  });
});

const reserved: PendingEntry = {
  bookingDate: '2026-01-30',
  valueDate: '2026-01-31',
  amountMinor: -1999n,
  currency: 'EUR',
  bankReference: 'pending-ref',
  description: 'pending text',
};
const undated: PendingEntry = { valueDate: '2026-02-02', amountMinor: -424_242n, currency: 'EUR' };
const blank: PendingEntry = { bookingDate: '2026-01-29', amountMinor: 0n, currency: 'EUR', description: '', bankReference: '' };

function pendingDelivery(rows: readonly StoredBooking[], pending: readonly PendingEntry[], added = 0): Delivery {
  return { ...delivery(rows, added), pending };
}

function pendingRow(entry: PendingEntry, position: number, syncRunId: number) {
  return {
    position,
    syncRunId,
    bookingDate: entry.bookingDate ?? null,
    valueDate: entry.valueDate ?? null,
    amountMinor: entry.amountMinor,
    currency: entry.currency,
    description: entry.description ?? null,
    bankReference: entry.bankReference ?? null,
  };
}

function storedPending(db: Database) {
  return db
    .select({
      position: pendingBookings.position,
      syncRunId: pendingBookings.syncRunId,
      bookingDate: pendingBookings.bookingDate,
      valueDate: pendingBookings.valueDate,
      amountMinor: pendingBookings.amountMinor,
      currency: pendingBookings.currency,
      description: pendingBookings.description,
      bankReference: pendingBookings.bankReference,
    })
    .from(pendingBookings)
    .orderBy(asc(pendingBookings.accountId), asc(pendingBookings.position));
}

async function commitPending(
  store: PostgresAccountStore,
  pending: readonly PendingEntry[],
  rows = [first, second, third],
  key = accountKey,
) {
  expect(
    await store.withAccount(key, window, async (tx) => {
      await tx.commit(committedState(rows), pendingDelivery(rows, pending));
      return 'committed';
    }),
  ).toBe('committed');
}

function attemptPending(store: PostgresAccountStore, pending: readonly PendingEntry[], rows = [first, second, third]) {
  return store.withAccount(accountKey, window, (tx) => rejectionOf(tx.commit(committedState(rows), pendingDelivery(rows, pending))));
}

describe.skipIf(!databaseAvailable)('PostgresAccountStore pending entries', () => {
  test('two complete commits keep only the pending rows of the second, in delivered order and tagged with its run', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store, db) => {
        await commitPending(store, [reserved, undated]);
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1), pendingRow(undated, 2, 1)]);
        await commitPending(store, [undated, blank, reserved]);
        expect(await storedPending(db)).toEqual([pendingRow(undated, 1, 2), pendingRow(blank, 2, 2), pendingRow(reserved, 3, 2)]);
        await withClient(url, async (sql) => {
          expect(await sql`select result from sync_runs order by id`).toEqual([{ result: 'complete' }, { result: 'complete' }]);
        });
      });
    });
  });

  test('an empty pending list deletes the stored pending rows', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store, db) => {
        await commitPending(store, [reserved, undated]);
        await commitPending(store, []);
        expect(await storedPending(db)).toEqual([]);
        await withClient(url, async (sql) => expect(await counts(sql)).toEqual({ bookings: 3, snapshots: 2, states: 1, runs: 2, open: 0 }));
      });
    });
  });

  test('a delivery without pending entries, a run without a commit and a state-only commit leave the pending rows', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store, db) => {
        await commitPending(store, [reserved, undated]);
        const kept = [pendingRow(reserved, 1, 1), pendingRow(undated, 2, 1)];
        const fourth = booking({ bookingDate: '2026-01-21', amountMinor: 7n, occurrence: 1 });
        const rows = [first, second, third, fourth];
        expect(
          await store.withAccount(accountKey, window, async (tx) => {
            await tx.commit(committedState(rows), { bookings: [fourth], added: 1 });
            return 'imported';
          }),
        ).toBe('imported');
        expect(await storedPending(db)).toEqual(kept);
        expect(await store.withAccount(accountKey, window, async () => 'read only')).toBe('read only');
        expect(await storedPending(db)).toEqual(kept);
        expect(await halt(store, accountKey)).toBe('halted');
        expect(await storedPending(db)).toEqual(kept);
        await withClient(url, async (sql) => {
          expect(await sql`select result from sync_runs order by id`).toEqual([
            { result: 'complete' },
            { result: 'complete' },
            { result: 'noChange' },
          ]);
        });
      });
    });
  });

  test('a rejected commit leaves the pending rows, the bookings and the checkpoint', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store, db) => {
        await commitPending(store, [reserved], [first, second]);
        const clash = { ...booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }), matchKey: first.matchKey };
        expect(await attemptPending(store, [undated, blank], [first, second, third, clash])).toEqual({
          reason: 'stateWriteFailed',
          message: '',
        });
        await withClient(url, async (sql) => {
          await sql`create function refuse_pending() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`;
          await sql`create trigger refuse_pending before insert on pending_bookings for each row execute function refuse_pending()`;
        });
        expect(await attemptPending(store, [undated], [first, second, third])).toEqual({ reason: 'stateWriteFailed', message: '' });
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1)]);
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first, second]));
        await withClient(url, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 1, states: 1, runs: 4, open: 0 });
          expect(await sql`select result from sync_runs order by id`).toEqual([
            { result: 'complete' },
            { result: 'rejected' },
            { result: 'rejected' },
            { result: 'noChange' },
          ]);
        });
      });
    });
  });

  test('a commit on a lost connection leaves the pending rows', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store, db) => {
        await commitPending(store, [reserved]);
        let rejection: unknown;
        await store.withAccount(accountKey, window, async (tx) => {
          await withClient(
            url,
            (sql) => sql`select pg_terminate_backend(pid, 5000) from pg_locks
              where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`,
          );
          rejection = await rejectionOf(
            tx.commit(committedState([first, second, third]), pendingDelivery([first, second, third], [undated])),
          );
          return 'returned';
        });
        expect(rejection).toMatchObject({ reason: 'stateWriteFailed', message: '' });
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1)]);
      });
    });
  });

  test('pending rows the database does not read back as delivered reject the commit', async () => {
    const tampering: [string, string][] = [
      ['amount', 'new.amount_minor := new.amount_minor + 1'],
      ['currency', "new.currency := 'USD'"],
      ['booking date', 'new.booking_date := new.booking_date + 1'],
      ['value date', 'new.value_date := new.value_date - 1'],
      ['description', "new.description := new.description || ' changed'"],
      ['bank reference', 'new.bank_reference := upper(new.bank_reference)'],
      ['missing booking date read as present', 'new.booking_date := coalesce(new.booking_date, new.value_date)'],
      ['missing value date read as present', 'new.value_date := coalesce(new.value_date, new.booking_date)'],
      ['missing description read as empty', "new.description := coalesce(new.description, '')"],
      ['missing bank reference read as empty', "new.bank_reference := coalesce(new.bank_reference, '')"],
      ['empty description read as missing', "new.description := nullif(new.description, '')"],
      ['reversed order', 'new.position := 4 - new.position'],
      ['gapped positions', 'new.position := new.position * 2'],
      ['dropped row', 'return null'],
      [
        'extra row',
        `if new.position = 1 then insert into pending_bookings (account_id, sync_run_id, position, value_date, amount_minor, currency)
          values (new.account_id, new.sync_run_id, 99, date '2026-02-02', 1, 'EUR'); end if`,
      ],
    ];
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store, db) => {
        await commitPending(store, [undated]);
        for (const [, statement] of tampering) {
          await withClient(url, async (sql) => {
            await sql.unsafe(
              `create function tamper_pending() returns trigger language plpgsql as $$ begin ${statement}; return new; end $$`,
            );
            await sql`create trigger tamper_pending before insert on pending_bookings for each row execute function tamper_pending()`;
          });
          const rejection = await attemptPending(store, [reserved, undated, blank]);
          await withClient(url, async (sql) => {
            await sql`drop trigger tamper_pending on pending_bookings`;
            await sql`drop function tamper_pending`;
          });
          expect(rejection).toEqual({ reason: 'stateWriteFailed', message: '' });
          expect(await storedPending(db)).toEqual([pendingRow(undated, 1, 1)]);
        }
        await withClient(url, async (sql) => expect(await counts(sql)).toMatchObject({ bookings: 3, snapshots: 1, open: 0 }));
        await commitPending(store, [reserved, undated, blank]);
        const runs = tampering.length + 2;
        expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, runs), pendingRow(undated, 2, runs), pendingRow(blank, 3, runs)]);
      });
    });
  });

  test('invalid delivered pending entries are rejected before anything is written', async () => {
    const cases: [string, unknown][] = [
      ['another currency', [{ ...reserved, currency: 'USD' }]],
      ['currency EURO', [{ ...reserved, currency: 'EURO' }]],
      ['lower-case currency', [{ ...reserved, currency: 'eur' }]],
      ['no date', [{ amountMinor: 1n, currency: 'EUR' }]],
      ['bad booking date', [{ ...reserved, bookingDate: '2026-02-30' }]],
      ['bad value date', [{ ...undated, valueDate: '20260202' }]],
      ['null booking date', [{ ...undated, bookingDate: null }]],
      ['number amount', [{ ...reserved, amountMinor: -1999 }]],
      ['number description', [{ ...reserved, description: 7 }]],
      ['null bank reference', [{ ...reserved, bankReference: null }]],
      ['null entry', [null]],
      ['a valid entry after an invalid one', [{ ...reserved, currency: 'USD' }, undated]],
      ['a list object', { 0: reserved, length: 1 }],
      ['null list', null],
    ];
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store, db) => {
        await commitPending(store, [reserved]);
        for (const [, pending] of cases) {
          expect(await attemptPending(store, pending as readonly PendingEntry[])).toEqual({ reason: 'stateWriteFailed', message: '' });
          expect(await storedPending(db)).toEqual([pendingRow(reserved, 1, 1)]);
          await withClient(url, async (sql) => expect(await counts(sql)).toMatchObject({ bookings: 3, snapshots: 1, open: 0 }));
        }
      });
    });
  });

  test('pending amounts round-trip exactly and never land in bookings or balance snapshots', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), async (store, db) => {
        const huge = { ...undated, amountMinor: big };
        const negative = { ...reserved, amountMinor: -big };
        await commitPending(store, [huge, negative, reserved, undated], [first, second]);
        const rows = await storedPending(db);
        expect(rows.map((row) => row.amountMinor)).toEqual([big, -big, -1999n, -424_242n]);
        expect(rows[0]?.amountMinor).toBe(big);
        expect(rows[1]?.amountMinor).toBe(-big);
        await withClient(url, async (sql) => {
          expect(await sql`select amount_minor::text as amount from pending_bookings order by position`).toEqual([
            { amount: '9007199254740993' },
            { amount: '-9007199254740993' },
            { amount: '-1999' },
            { amount: '-424242' },
          ]);
          expect(await counts(sql)).toEqual({ bookings: 2, snapshots: 1, states: 1, runs: 1, open: 0 });
          expect(
            await sql`select (select count(*)::int from bookings where amount_minor in (-1999, -424242, -9007199254740993)) as bookings,
              (select count(*)::int from balance_snapshots where amount_minor <> 9007199254740993) as snapshots`,
          ).toEqual([{ bookings: 0, snapshots: 0 }]);
        });
        expect(await store.withAccount(accountKey, window, async (tx) => tx.state)).toEqual(committedState([first, second]));
      });
    });
  });
});

describe.skipIf(!databaseAvailable)('PostgresAccountStore pending entries per account', () => {
  test('replacing the pending rows of one account leaves those of another account of the login', async () => {
    await withTestDatabase(async (url) => {
      await withLoginStore(url, await newKey(), async (store, db) => {
        await commitPending(store, [reserved], [first]);
        await commitPending(store, [undated, blank], [secondFirst], secondKey);
        await commitPending(store, [], [first]);
        const [other] = await db.select({ id: pendingBookings.accountId }).from(pendingBookings).limit(1);
        expect(await storedPending(db)).toEqual([pendingRow(undated, 1, 2), pendingRow(blank, 2, 2)]);
        await withClient(url, async (sql) => {
          expect(await sql`select account_key from accounts where id = ${other?.id}`).toEqual([{ account_key: secondKey }]);
        });
      });
    });
  });
});
