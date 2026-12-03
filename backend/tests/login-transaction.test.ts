import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import type { BankStore, DateRange, LoginState, LoginTransaction } from '../src/banking/account-store';
import { ValidationError } from '../src/banking/fints/checks';
import { closeDatabase, type Database, openDatabase } from '../src/storage/database';
import { PostgresAccountStore } from '../src/storage/postgres-account-store';
import { parseSessionKey } from '../src/storage/session-cipher';
import { MemoryAccountStore } from './fixtures/memory-account-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const loginKey = '50010517';
const first = { accountKey: 'scope-first', bankCode: loginKey, iban: 'DE02500105170000000000', currency: 'EUR' };
const second = { accountKey: 'scope-second', bankCode: loginKey, iban: 'DE89370400440532013000', currency: 'EUR' };
const window: DateRange = { from: '2026-01-01', to: '2026-01-31' };
const acknowledge = { acknowledgeUnknownOutcome: true } as const;
const busy = { kind: 'busy' } as const;

interface Harness {
  store(sessionKey?: 'first' | 'second'): BankStore;
  runs(): Promise<number>;
  row(): Promise<unknown>;
  login(): Promise<LoginState & { readonly interrupted: boolean }>;
}

type WithHarness = (run: (harness: Harness) => Promise<void>) => Promise<void>;

async function newKey(): Promise<CryptoKey> {
  const key = await parseSessionKey(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'));
  if (!key) throw new Error('no key');
  return key;
}

function gate() {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

function snapshot(store: BankStore) {
  return store.withLogin(loginKey, async (tx) => ({ ...tx.state, interrupted: tx.interrupted }));
}

function outcome(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => 'resolved',
    () => 'rejected',
  );
}

function rejectionReason(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof ValidationError ? error.reason : 'rejected without a reason'),
  );
}

function within<T>(promise: Promise<T>, milliseconds = 3000): Promise<T | 'timedOut'> {
  return Promise.race([promise, Bun.sleep(milliseconds).then(() => 'timedOut' as const)]);
}

const withMemory: WithHarness = async (run) => {
  const origin = new MemoryAccountStore([first, second]);
  const store = (sessionKey: 'first' | 'second' = 'first') =>
    new MemoryAccountStore([first, second], origin.bank, sessionKey === 'first' ? undefined : 'second-session-key');
  await run({
    store,
    runs: async () => [...origin.bank.accounts.values()].reduce((count, account) => count + account.runs.length, 0),
    row: async () => {
      const { authHalted, session, sessionKey, journalOpen } = origin.login;
      return { authHalted, session, sessionKey, journalOpen };
    },
    login: async () => {
      const state = await snapshot(store());
      if ('kind' in state) throw new Error('login unreadable');
      return state;
    },
  });
};

const withPostgres: WithHarness = async (run) => {
  await withTestDatabase(async (url) => {
    const keys = { first: await newKey(), second: await newKey() };
    const db: Database = openDatabase(url);
    const sql = new SQL(url);
    try {
      const store = (sessionKey: 'first' | 'second' = 'first') => new PostgresAccountStore(db, keys[sessionKey], [first, second]);
      await run({
        store,
        runs: async () => ((await sql`select count(*)::int as n from sync_runs`) as { n: number }[])[0]?.n ?? -1,
        row: () => sql`select auth_halted, encode(session_ciphertext, 'hex') as session, run_started_at from bank_logins`,
        login: async () => {
          const state = await snapshot(store());
          if ('kind' in state) throw new Error('login unreadable');
          return state;
        },
      });
    } finally {
      await sql.close();
      await closeDatabase(db);
    }
  });
};

function halt(store: BankStore, accountKey: string) {
  return store.withAccount(accountKey, null, async (tx) => {
    await tx.commit({ ...tx.state, authHalted: true });
    return 'halted';
  });
}

describe.each([
  ['memory store', withMemory, false],
  ['postgres store', withPostgres, !databaseAvailable],
] as const)('%s login scope', (_name, withHarness, skip) => {
  test.skipIf(skip)('a same-instance withAccount outside the login op takes the login lock and gets busy', async () => {
    await withHarness(async ({ store, runs }) => {
      const holder = store();
      const inside = gate();
      const release = gate();
      let called = false;
      const login = holder.withLogin(loginKey, async () => {
        inside.open();
        await release.promise;
        return 'login done';
      });
      await inside.promise;
      const outside = await holder.withAccount(first.accountKey, window, async () => {
        called = true;
      });
      release.open();
      expect({ outside, login: await login, called, runs: await runs() }).toEqual({
        outside: busy,
        login: 'login done',
        called: false,
        runs: 0,
      });
    });
  });

  test.skipIf(skip)('a second account transaction in the same login op gets busy and the first halt survives', async () => {
    await withHarness(async ({ store, login }) => {
      const holder = store();
      const loaded = gate();
      let called = false;
      const result = await holder.withLogin(loginKey, async () => {
        const left = holder.withAccount(first.accountKey, null, async (tx) => {
          await loaded.promise;
          await tx.commit({ ...tx.state, authHalted: true });
          return 'first halted';
        });
        const right = holder.withAccount(second.accountKey, null, async (tx) => {
          called = true;
          await tx.commit({ ...tx.state });
          return 'second committed';
        });
        loaded.open();
        return Promise.all([left, right]);
      });
      expect({ result, called }).toEqual({ result: ['first halted', busy], called: false });
      expect((await login()).authHalted).toBe(true);
    });
  });

  test.skipIf(skip)('withAccount after saveSession in the same login op gets busy without a run', async () => {
    await withHarness(async ({ store, runs, login }) => {
      const holder = store();
      let called = false;
      const result = await holder.withLogin(loginKey, async (tx) => {
        const saved = await tx.saveSession('fresh-session');
        const account = await within(
          holder.withAccount(first.accountKey, window, async (inner) => {
            called = true;
            await inner.commit({ ...inner.state, authHalted: true });
          }),
        );
        return { saved, account };
      });
      expect({ result, called, runs: await runs() }).toEqual({ result: { saved: 'saved', account: busy }, called: false, runs: 0 });
      expect(await login()).toEqual({ authHalted: false, session: 'fresh-session', interrupted: false });
    });
  });

  test.skipIf(skip)('withAccount after a login commit in the same login op gets busy without a run', async () => {
    await withHarness(async ({ store, runs, login }) => {
      const holder = store();
      let seen: unknown = 'not called';
      const result = await holder.withLogin(loginKey, async (tx) => {
        await tx.commit({ authHalted: true, session: null });
        return within(
          holder.withAccount(first.accountKey, window, async (inner) => {
            seen = inner.state.authHalted;
          }),
        );
      });
      expect({ result, seen, runs: await runs() }).toEqual({ result: busy, seen: 'not called', runs: 0 });
      expect((await login()).authHalted).toBe(true);
    });
  });

  test.skipIf(skip)('an account transaction started late from the login op is refused once the scope closed', async () => {
    await withHarness(async ({ store, runs }) => {
      const holder = store();
      let late: Promise<unknown> = Promise.resolve('not started');
      let called = false;
      const started = gate();
      expect(
        await holder.withLogin(loginKey, async () => {
          setTimeout(() => {
            late = holder.withAccount(first.accountKey, window, async () => {
              called = true;
            });
            started.open();
          }, 20);
          return 'returned';
        }),
      ).toBe('returned');
      await started.promise;
      expect({ late: await late, called, runs: await runs() }).toEqual({ late: busy, called: false, runs: 0 });
    });
  });

  test.skipIf(skip)('an account transaction the login op did not await finishes before the login ends', async () => {
    await withHarness(async ({ store, login }) => {
      const holder = store();
      const release = gate();
      let finished = false;
      const ended = holder.withLogin(loginKey, async () => {
        void holder.withAccount(first.accountKey, null, async (tx) => {
          await release.promise;
          await tx.commit({ ...tx.state, authHalted: true });
          finished = true;
        });
        return 'returned';
      });
      await Bun.sleep(50);
      const early = await within(ended, 100);
      release.open();
      expect({ early, ended: await ended, finished }).toEqual({ early: 'timedOut', ended: 'returned', finished: true });
      expect((await login()).authHalted).toBe(true);
    });
  });

  test.skipIf(skip)('a login write while an account transaction is active is rejected', async () => {
    await withHarness(async ({ store, login }) => {
      const holder = store();
      const release = gate();
      const result = await holder.withLogin(loginKey, async (tx) => {
        const account = holder.withAccount(first.accountKey, null, async () => {
          await release.promise;
          return 'account done';
        });
        await Bun.sleep(20);
        const saved = await outcome(within(tx.saveSession('fresh-session')));
        release.open();
        return { saved, account: await account };
      });
      expect(result).toEqual({ saved: 'rejected', account: 'account done' });
      expect((await login()).session).toBeNull();
    });
  });

  test.skipIf(skip)('a login commit after an account halt in the same op is rejected and the halt stays', async () => {
    await withHarness(async ({ store, login }) => {
      const holder = store();
      const result = await holder.withLogin(loginKey, async (tx) => {
        const halted = await halt(holder, first.accountKey);
        const committed = await outcome(tx.commit({ ...tx.state, session: 'fresh-session' }));
        return { halted, committed };
      });
      expect(result).toEqual({ halted: 'halted', committed: 'rejected' });
      expect(await login()).toEqual({ authHalted: true, session: null, interrupted: false });
    });
  });

  test.skipIf(skip)('an open login journal survives an op that throws and makes the next login interrupted', async () => {
    await withHarness(async ({ store, login }) => {
      const holder = store();
      const thrown = await holder.withLogin(loginKey, async (tx) => {
        await tx.openJournal();
        throw new Error('bank call crashed');
      });
      expect(thrown).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
      expect((await login()).interrupted).toBe(true);
      expect(await holder.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
    });
  });

  test.skipIf(skip)('a login commit closes the journal, even when it keeps the loaded state', async () => {
    await withHarness(async ({ store, login }) => {
      const holder = store();
      expect(
        await holder.withLogin(loginKey, async (tx) => {
          await tx.openJournal();
          await tx.commit(tx.state);
          return 'closed';
        }),
      ).toBe('closed');
      expect(await login()).toEqual({ authHalted: false, session: null, interrupted: false });
      expect(
        await holder.withLogin(loginKey, async (tx) => {
          await tx.openJournal();
          await tx.commit({ authHalted: true, session: null });
          return 'halted';
        }),
      ).toBe('halted');
      expect(await login()).toEqual({ authHalted: true, session: null, interrupted: false });
    });
  });

  test.skipIf(skip)('a rejected login commit after openJournal leaves the login interrupted', async () => {
    await withHarness(async ({ store, login }) => {
      const holder = store();
      const committed = await holder.withLogin(loginKey, async (tx: LoginTransaction) => {
        await tx.openJournal();
        return outcome(tx.commit({ authHalted: 'yes', session: null } as unknown as LoginState));
      });
      expect(committed).toBe('rejected');
      expect((await login()).interrupted).toBe(true);
    });
  });

  test.skipIf(skip)('recoverInterruptedRun closes an open login journal and halts the login', async () => {
    await withHarness(async ({ store, login }) => {
      const holder = store();
      await holder.withLogin(loginKey, async (tx) => {
        await tx.openJournal();
        throw new Error('bank call crashed');
      });
      expect(await holder.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'recovered' });
      expect(await login()).toEqual({ authHalted: true, session: null, interrupted: false });
      expect(await holder.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'notNeeded' });
    });
  });

  test.skipIf(skip)('openJournal after a login write is rejected', async () => {
    await withHarness(async ({ store, login }) => {
      const holder = store();
      const opened = await holder.withLogin(loginKey, async (tx) => {
        await tx.saveSession('fresh-session');
        return outcome(within(tx.openJournal()));
      });
      expect(opened).toBe('rejected');
      expect(await login()).toEqual({ authHalted: false, session: 'fresh-session', interrupted: false });
    });
  });

  test.skipIf(skip)('an interrupted login does not open its session, so an unreadable session cannot hide the interruption', async () => {
    await withHarness(async ({ store }) => {
      expect(await store().withLogin(loginKey, (tx) => tx.saveSession('fresh-session'))).toBe('saved');
      await store().withAccount(first.accountKey, window, async () => {
        throw new Error('crash after the bank call');
      });
      const rekeyed = store('second');
      expect(await rekeyed.withLogin(loginKey, async (tx) => ({ state: tx.state, interrupted: tx.interrupted }))).toEqual({
        state: { authHalted: false, session: null },
        interrupted: true,
      });
    });
  });

  test.each([
    ['commit', 'an open journal'],
    ['saveSession', 'an open journal'],
    ['openJournal', 'an open journal'],
    ['commit', 'a crashed account run'],
    ['saveSession', 'a crashed account run'],
    ['openJournal', 'a crashed account run'],
  ] as const)(
    'while the login is interrupted, %s is refused with stateWriteFailed after %s, changes nothing and recovery still halts',
    async (method, source) => {
      if (skip) return;
      await withHarness(async ({ store, row, login }) => {
        const holder = store();
        expect(await holder.withLogin(loginKey, (tx) => tx.saveSession('kept-session'))).toBe('saved');
        if (source === 'an open journal') {
          await holder.withLogin(loginKey, async (tx) => {
            await tx.openJournal();
            throw new Error('bank call crashed');
          });
        } else {
          await holder.withAccount(first.accountKey, window, async () => {
            throw new Error('crash after the bank call');
          });
        }
        const before = await row();
        const refused = await holder.withLogin(loginKey, async (tx) => {
          const call = {
            commit: () => tx.commit(tx.state),
            saveSession: () => tx.saveSession('fresh-session'),
            openJournal: () => tx.openJournal(),
          }[method];
          return { interrupted: tx.interrupted, outcome: await rejectionReason(call()) };
        });
        expect(refused).toEqual({ interrupted: true, outcome: 'stateWriteFailed' });
        expect(await row()).toEqual(before);
        expect(await holder.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'recovered' });
        expect(await login()).toEqual({ authHalted: true, session: 'kept-session', interrupted: false });
      });
    },
  );
});
