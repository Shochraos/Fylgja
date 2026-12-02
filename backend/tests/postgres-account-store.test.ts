import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { eq } from 'drizzle-orm';
import type { AccountState, AccountTransaction, Delivery, StoredBooking } from '../src/banking/account-store';
import type { BookedBalance } from '../src/banking/fints/types';
import { stateDigest } from '../src/banking/state-values';
import { closeDatabase, type Database, openDatabase } from '../src/storage/database';
import { PostgresAccountStore } from '../src/storage/postgres-account-store';
import { balanceSnapshots, bookings } from '../src/storage/schema';
import { parseSessionKey } from '../src/storage/session-cipher';
import { expectSafeDiagnostic } from './fixtures/reason-privacy';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const accountKey = 'store-test-account';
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

function committedState(rows: readonly StoredBooking[], session = 'fixture-session'): AccountState {
  return {
    authHalted: false,
    session,
    committed: {
      window,
      through: window.to,
      rows: evidence(rows),
      balance: { amountMinor: balance.amountMinor.toString(), currency: balance.currency, observedAt: balance.observedAt },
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

async function crash(url: string, store: PostgresAccountStore) {
  return store.withAccount(accountKey, window, async () => {
    const terminated = await withClient(
      url,
      (sql) => sql`select pg_terminate_backend(pid, 5000) as ok from pg_locks
        where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`,
    );
    expect(terminated).toEqual([{ ok: true }]);
    return 'survived';
  });
}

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
        const [row]: { session_ciphertext: Uint8Array }[] = await sql`select session_ciphertext from sync_state`;
        const bytes = Buffer.from(row?.session_ciphertext ?? new Uint8Array());
        expect(bytes.length).toBeGreaterThan(0);
        expect(bytes.includes('fixture-session-secret')).toBe(false);
      });
    });
  });

  test('a different session key gives stateUnreadable without starting a run', async () => {
    await withTestDatabase(async (url) => {
      await withStore(url, await newKey(), (store) => commitInitial(store));
      await withStore(url, await newKey(), async (store) => {
        let called = false;
        const result = await store.withAccount(accountKey, window, async () => {
          called = true;
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        expect(called).toBe(false);
      });
      await withClient(url, async (sql) => expect((await counts(sql))?.runs).toBe(1));
    });
  });

  test('an invalid booking rolls the whole commit back, commit rejects, and the run stays unfinished', async () => {
    await withTestDatabase(async (url) => {
      const key = await newKey();
      await withStore(url, key, async (store) => {
        await commitInitial(store, [first]);
        const invalid = booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }, 'EURO');
        let rejection: unknown;
        const result = await store.withAccount(accountKey, window, async (tx) => {
          const next = { ...committedState([first, third, invalid], 'fixture-session-new'), authHalted: false };
          rejection = await tx.commit(next, delivery([first, third, invalid])).then(
            () => undefined,
            (error: unknown) => error,
          );
          return 'returned';
        });
        expect(rejection).toMatchObject({ reason: 'stateWriteFailed', message: '' });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
        await withClient(url, async (sql) => {
          expect(await counts(sql)).toEqual({ bookings: 1, snapshots: 1, states: 1, runs: 2, open: 1 });
          expect(await sql`select id from bookings`).toEqual([{ id: first.id }]);
        });
      });
      await withStore(url, key, async (store) => {
        expect(await store.withAccount(accountKey, window, async () => 'ran')).toEqual({
          kind: 'recoveryRequired',
          reason: 'interruptedRun',
        });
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
          const recovery = await other.recoverInterruptedRun(accountKey, acknowledge);
          const reset = await other.resetAuth(accountKey);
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
        expect(await store.resetAuth(accountKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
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
        expect(await store.recoverInterruptedRun(accountKey, missing)).toEqual({
          kind: 'failed',
          reason: 'recoveryAcknowledgementRequired',
        });
        expect(await store.recoverInterruptedRun(accountKey, acknowledge)).toEqual({ kind: 'recovered' });
        expect(await store.recoverInterruptedRun(accountKey, acknowledge)).toEqual({ kind: 'notNeeded' });
        const halted = await store.withAccount(accountKey, window, async (tx: AccountTransaction) => tx.state);
        expect(halted).toEqual({ ...committedState([first, second, third]), authHalted: true });
        expect(await store.resetAuth(accountKey)).toEqual({ kind: 'reset' });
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

  test('database errors map to fixed reasons without exception text', async () => {
    await withTestDatabase(async (url) => {
      const db = openDatabase(url.replace(/ft_test_[a-z0-9]+/, 'ft_missing_database'));
      try {
        const store = new PostgresAccountStore(db, await newKey(), account);
        const result = await store.withAccount(accountKey, window, async () => 'ran');
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        expect(await store.recoverInterruptedRun(accountKey, acknowledge)).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
