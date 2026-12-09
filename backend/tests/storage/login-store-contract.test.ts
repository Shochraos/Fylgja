import { describe, expect, test } from 'bun:test';
import type { AccountState, BankStore, LoginState, LoginTransaction, StoredBooking } from '../../src/banking/account-store';
import { ValidationError } from '../../src/banking/fints/checks';
import { syncAccount } from '../../src/banking/sync';
import {
  account,
  accountKey,
  committedState,
  delivery,
  first,
  rejectionOf,
  secondFirst,
  secondKey,
  window,
} from '../fixtures/postgres-store';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import { contractLogin, otherLogin, otherLoginAccount, type StoreHarness, storeHarnesses } from '../fixtures/store-contract';

const acknowledge = { acknowledgeUnknownOutcome: true } as const;
const busy = { kind: 'busy' } as const;
const recoveryRequired = { kind: 'recoveryRequired', reason: 'interruptedRun' } as const;
const stateWriteFailed = { kind: 'failed', reason: 'stateWriteFailed' } as const;
const mismatch = { kind: 'failed', reason: 'accountKeyMismatch' } as const;
const writeFailed = { reason: 'stateWriteFailed', message: '' } as const;

function gate() {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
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

async function snapshot(store: BankStore) {
  const state = await store.withLogin(contractLogin, async (tx) => ({ ...tx.state, interrupted: tx.interrupted }));
  if ('kind' in state) throw new Error('login unreadable');
  return state;
}

function halt(store: BankStore, key: string) {
  return store.withAccount(key, null, async (tx) => {
    await tx.commit({ ...tx.state, authHalted: true });
    return 'halted';
  });
}

async function state(store: BankStore, key = accountKey): Promise<AccountState> {
  const result = await store.withAccount(key, null, async (tx) => tx.state);
  if ('kind' in result) throw new Error(`state unreadable: ${result.kind}`);
  return result;
}

async function commitRows(store: BankStore, rows: readonly StoredBooking[], key = accountKey) {
  expect(
    await store.withAccount(key, window, async (tx) => {
      await tx.commit(committedState(rows), delivery(rows));
      return 'committed';
    }),
  ).toBe('committed');
}

async function crash(store: BankStore, key = accountKey) {
  const result = await store.withAccount(key, window, async () => {
    throw new Error('crash after the bank call');
  });
  expectSafeDiagnostic(result as { kind: string }).toEqual(stateWriteFailed);
}

async function runCount(h: StoreHarness): Promise<number> {
  return (await h.runs(accountKey)).length + (await h.runs(secondKey)).length;
}

describe.each(storeHarnesses)('%s login contract', (_name, withHarness, skip) => {
  const run = (body: (h: StoreHarness) => Promise<void>) => withHarness(body);

  test.skipIf(skip)('two accounts of one login share the auth halt and the session', async () => {
    await run(async (h) => {
      const store = h.open();
      await commitRows(store, [first]);
      expect(await state(store, secondKey)).toEqual({ authHalted: false, session: 'fixture-session', committed: null });
      expect(await halt(store, secondKey)).toBe('halted');
      expect(await state(store)).toEqual({ ...committedState([first]), authHalted: true });
      expect(await store.withLogin(contractLogin, async (tx) => tx.state)).toEqual({ authHalted: true, session: 'fixture-session' });
      expect(await h.keys()).toEqual({ logins: [contractLogin], accounts: [accountKey, secondKey] });
      expect(await h.loginRow()).toEqual({ authHalted: true, sealed: true, journalOpen: false });
    });
  });

  test.skipIf(skip)('withLogin holds the login lock: another store is busy, the same store still runs its accounts', async () => {
    await run(async (h) => {
      const holder = h.open();
      const other = h.open();
      let called = false;
      const result = await holder.withLogin(contractLogin, async (tx) => {
        const seen = {
          account: await other.withAccount(secondKey, window, async () => {
            called = true;
          }),
          login: await other.withLogin(contractLogin, async () => 'ran'),
          reset: await other.resetAuth(contractLogin),
          recovery: await other.recoverInterruptedRun(contractLogin, acknowledge),
        };
        await commitRows(holder, [first]);
        const session = await holder.withAccount(secondKey, null, async (inner) => inner.state.session);
        return { seen, session, state: tx.state, interrupted: tx.interrupted };
      });
      expect(result).toEqual({
        seen: { account: busy, login: busy, reset: busy, recovery: busy },
        session: 'fixture-session',
        state: { authHalted: false, session: null },
        interrupted: false,
      });
      expect({ called, first: await h.runs(accountKey), second: await h.runs(secondKey) }).toEqual({
        called: false,
        first: ['complete'],
        second: [],
      });
    });
  });

  test.skipIf(skip)('a same-instance withAccount outside the login op takes the login lock and gets busy', async () => {
    await run(async (h) => {
      const holder = h.open();
      const inside = gate();
      const release = gate();
      let called = false;
      const login = holder.withLogin(contractLogin, async () => {
        inside.open();
        await release.promise;
        return 'login done';
      });
      await inside.promise;
      const outside = await holder.withAccount(accountKey, window, async () => {
        called = true;
      });
      release.open();
      expect({ outside, login: await login, called, runs: await runCount(h) }).toEqual({
        outside: busy,
        login: 'login done',
        called: false,
        runs: 0,
      });
    });
  });

  test.skipIf(skip)('a second account transaction in the same login op gets busy and the first halt survives', async () => {
    await run(async (h) => {
      const holder = h.open();
      const loaded = gate();
      let called = false;
      const result = await holder.withLogin(contractLogin, async () => {
        const left = holder.withAccount(accountKey, null, async (tx) => {
          await loaded.promise;
          await tx.commit({ ...tx.state, authHalted: true });
          return 'first halted';
        });
        const right = holder.withAccount(secondKey, null, async (tx) => {
          called = true;
          await tx.commit({ ...tx.state });
          return 'second committed';
        });
        loaded.open();
        return Promise.all([left, right]);
      });
      expect({ result, called }).toEqual({ result: ['first halted', busy], called: false });
      expect((await snapshot(h.open())).authHalted).toBe(true);
    });
  });

  test.skipIf(skip)('withAccount after saveSession in the same login op gets busy without a run', async () => {
    await run(async (h) => {
      const holder = h.open();
      let called = false;
      const result = await holder.withLogin(contractLogin, async (tx) => {
        const saved = await tx.saveSession('fresh-session');
        const accountResult = await within(
          holder.withAccount(accountKey, window, async (inner) => {
            called = true;
            await inner.commit({ ...inner.state, authHalted: true });
          }),
        );
        return { saved, account: accountResult };
      });
      expect({ result, called, runs: await runCount(h) }).toEqual({ result: { saved: 'saved', account: busy }, called: false, runs: 0 });
      expect(await snapshot(h.open())).toEqual({ authHalted: false, session: 'fresh-session', interrupted: false });
    });
  });

  test.skipIf(skip)('withAccount after a login commit in the same login op gets busy without a run', async () => {
    await run(async (h) => {
      const holder = h.open();
      let seen: unknown = 'not called';
      const result = await holder.withLogin(contractLogin, async (tx) => {
        await tx.commit({ authHalted: true, session: null });
        return within(
          holder.withAccount(accountKey, window, async (inner) => {
            seen = inner.state.authHalted;
          }),
        );
      });
      expect({ result, seen, runs: await runCount(h) }).toEqual({ result: busy, seen: 'not called', runs: 0 });
      expect((await snapshot(h.open())).authHalted).toBe(true);
    });
  });

  test.skipIf(skip)('an account transaction started late from the login op is refused once the scope closed', async () => {
    await run(async (h) => {
      const holder = h.open();
      let late: Promise<unknown> = Promise.resolve('not started');
      let called = false;
      const started = gate();
      expect(
        await holder.withLogin(contractLogin, async () => {
          setTimeout(() => {
            late = holder.withAccount(accountKey, window, async () => {
              called = true;
            });
            started.open();
          }, 20);
          return 'returned';
        }),
      ).toBe('returned');
      await started.promise;
      expect({ late: await late, called, runs: await runCount(h) }).toEqual({ late: busy, called: false, runs: 0 });
    });
  });

  test.skipIf(skip)('an account transaction the login op did not await finishes before the login ends', async () => {
    await run(async (h) => {
      const holder = h.open();
      const release = gate();
      let finished = false;
      const ended = holder.withLogin(contractLogin, async () => {
        void holder.withAccount(accountKey, null, async (tx) => {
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
      expect((await snapshot(h.open())).authHalted).toBe(true);
    });
  });

  test.skipIf(skip)('a login write while an account transaction is active is rejected', async () => {
    await run(async (h) => {
      const holder = h.open();
      const release = gate();
      const result = await holder.withLogin(contractLogin, async (tx) => {
        const accountResult = holder.withAccount(accountKey, null, async () => {
          await release.promise;
          return 'account done';
        });
        await Bun.sleep(20);
        const saved = await outcome(within(tx.saveSession('fresh-session')));
        release.open();
        return { saved, account: await accountResult };
      });
      expect(result).toEqual({ saved: 'rejected', account: 'account done' });
      expect((await snapshot(h.open())).session).toBeNull();
    });
  });

  test.skipIf(skip)('a login commit after an account halt in the same op is rejected and the halt stays', async () => {
    await run(async (h) => {
      const holder = h.open();
      const result = await holder.withLogin(contractLogin, async (tx) => {
        const halted = await halt(holder, accountKey);
        const committed = await outcome(tx.commit({ ...tx.state, session: 'fresh-session' }));
        return { halted, committed };
      });
      expect(result).toEqual({ halted: 'halted', committed: 'rejected' });
      expect(await snapshot(h.open())).toEqual({ authHalted: true, session: null, interrupted: false });
    });
  });

  test.skipIf(skip)('saveSession returns halted after an account transaction set the halt, otherwise saves the session', async () => {
    await run(async (h) => {
      const store = h.open();
      const refused = await store.withLogin(contractLogin, async (tx) => {
        expect(await halt(store, accountKey)).toBe('halted');
        return tx.saveSession('fresh-session');
      });
      expect(refused).toBe('halted');
      expect(await store.withLogin(contractLogin, async (tx) => tx.state)).toEqual({ authHalted: true, session: null });
      expect(await store.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
      expect(await store.withLogin(contractLogin, (tx) => tx.saveSession('fresh-session'))).toBe('saved');
      expect(await state(store, secondKey)).toEqual({ authHalted: false, session: 'fresh-session', committed: null });
      const twice = await store.withLogin(contractLogin, async (tx) => {
        await tx.saveSession('third-session');
        return rejectionOf(tx.commit({ authHalted: true, session: null }));
      });
      expect(twice).toEqual(writeFailed);
      expect(await store.withLogin(contractLogin, async (tx) => tx.state)).toEqual({ authHalted: false, session: 'third-session' });
    });
  });

  test.skipIf(skip)('a login commit is single-use, checked, rolled back when the op throws and fails the op when lost', async () => {
    await run(async (h) => {
      const store = h.open();
      const invalid = await store.withLogin(contractLogin, (tx) =>
        rejectionOf(tx.commit({ authHalted: 'yes', session: null } as unknown as LoginState)),
      );
      expect(invalid).toEqual(writeFailed);
      const thrown = await store.withLogin(contractLogin, async (tx) => {
        await tx.commit({ authHalted: true, session: 'login-session' });
        throw new Error('private op text');
      });
      expectSafeDiagnostic(thrown as { kind: string }).toEqual(stateWriteFailed);
      expect(await store.withLogin(contractLogin, async (tx) => tx.state)).toEqual({ authHalted: false, session: null });
      const lost = await store.withLogin(contractLogin, async (tx) => {
        await h.loseCommit(store);
        return tx.commit({ authHalted: true, session: null }).catch(() => 'observed');
      });
      expectSafeDiagnostic(lost as { kind: string }).toEqual(stateWriteFailed);
      expect(await store.withLogin(contractLogin, async (tx) => tx.state)).toEqual({ authHalted: false, session: null });
      const twice = await store.withLogin(contractLogin, async (tx) => {
        await tx.commit({ authHalted: true, session: 'login-session' });
        return rejectionOf(tx.commit({ authHalted: false, session: null }));
      });
      expect(twice).toEqual(writeFailed);
      expect(await state(store)).toEqual({ authHalted: true, session: 'login-session', committed: null });
    });
  });

  test.skipIf(skip)('an open login journal survives an op that throws and makes the next login interrupted', async () => {
    await run(async (h) => {
      const holder = h.open();
      const thrown = await holder.withLogin(contractLogin, async (tx) => {
        await tx.openJournal();
        throw new Error('bank call crashed');
      });
      expect(thrown).toEqual(stateWriteFailed);
      expect((await snapshot(h.open())).interrupted).toBe(true);
      expect(await holder.resetAuth(contractLogin)).toEqual(recoveryRequired);
    });
  });

  test.skipIf(skip)('a login commit closes the journal, even when it keeps the loaded state', async () => {
    await run(async (h) => {
      const holder = h.open();
      expect(
        await holder.withLogin(contractLogin, async (tx) => {
          await tx.openJournal();
          await tx.commit(tx.state);
          return 'closed';
        }),
      ).toBe('closed');
      expect(await snapshot(h.open())).toEqual({ authHalted: false, session: null, interrupted: false });
      expect(
        await holder.withLogin(contractLogin, async (tx) => {
          await tx.openJournal();
          await tx.commit({ authHalted: true, session: null });
          return 'halted';
        }),
      ).toBe('halted');
      expect(await snapshot(h.open())).toEqual({ authHalted: true, session: null, interrupted: false });
    });
  });

  test.skipIf(skip)('a rejected login commit after openJournal leaves the login interrupted', async () => {
    await run(async (h) => {
      const holder = h.open();
      const committed = await holder.withLogin(contractLogin, async (tx: LoginTransaction) => {
        await tx.openJournal();
        return outcome(tx.commit({ authHalted: 'yes', session: null } as unknown as LoginState));
      });
      expect(committed).toBe('rejected');
      expect((await snapshot(h.open())).interrupted).toBe(true);
    });
  });

  test.skipIf(skip)('openJournal after a login write is rejected', async () => {
    await run(async (h) => {
      const holder = h.open();
      const opened = await holder.withLogin(contractLogin, async (tx) => {
        await tx.saveSession('fresh-session');
        return outcome(within(tx.openJournal()));
      });
      expect(opened).toBe('rejected');
      expect(await snapshot(h.open())).toEqual({ authHalted: false, session: 'fresh-session', interrupted: false });
    });
  });

  test.skipIf(skip)(
    'interrupted is true when any account of the login has an unfinished run, also for a store without accounts',
    async () => {
      await run(async (h) => {
        const store = h.open();
        await commitRows(store, [first]);
        expect(await store.withLogin(contractLogin, async (tx) => tx.interrupted)).toBe(false);
        await crash(store, secondKey);
        expect(await h.open().withLogin(contractLogin, async (tx) => tx.interrupted)).toBe(true);
        expect(await store.resetAuth(contractLogin)).toEqual(recoveryRequired);
        const empty = h.open([], { loginBankCode: contractLogin });
        expect(await empty.withLogin(contractLogin, async (tx) => tx.interrupted)).toBe(true);
      });
    },
  );

  test.skipIf(skip)('an interrupted login does not open its session, so an unreadable session cannot hide the interruption', async () => {
    await run(async (h) => {
      expect(await h.open().withLogin(contractLogin, (tx) => tx.saveSession('fresh-session'))).toBe('saved');
      await crash(h.open());
      const rekeyed = h.open(undefined, { sessionKey: 'second' });
      expect(await rekeyed.withLogin(contractLogin, async (tx) => ({ state: tx.state, interrupted: tx.interrupted }))).toEqual({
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
      await run(async (h) => {
        const holder = h.open();
        expect(await holder.withLogin(contractLogin, (tx) => tx.saveSession('kept-session'))).toBe('saved');
        if (source === 'an open journal') {
          await holder.withLogin(contractLogin, async (tx) => {
            await tx.openJournal();
            throw new Error('bank call crashed');
          });
        } else {
          await crash(holder);
        }
        const before = await h.rawLogin();
        const refused = await holder.withLogin(contractLogin, async (tx) => {
          const call = {
            commit: () => tx.commit(tx.state),
            saveSession: () => tx.saveSession('fresh-session'),
            openJournal: () => tx.openJournal(),
          }[method];
          return { interrupted: tx.interrupted, outcome: await rejectionReason(call()) };
        });
        expect(refused).toEqual({ interrupted: true, outcome: 'stateWriteFailed' });
        expect(await h.rawLogin()).toEqual(before);
        expect(await holder.recoverInterruptedRun(contractLogin, acknowledge)).toEqual({ kind: 'recovered' });
        expect(await snapshot(h.open())).toEqual({ authHalted: true, session: 'kept-session', interrupted: false });
      });
    },
  );

  test.each([
    ['an open login journal', 'journal'],
    ['an unfinished run of another account', 'account'],
  ] as const)('withAccount outside a login op returns recoveryRequired after %s without calling the op', async (_name, source) => {
    if (skip) return;
    await run(async (h) => {
      const store = h.open();
      if (source === 'journal') {
        await store.withLogin(contractLogin, async (tx) => {
          await tx.openJournal();
          throw new Error('synthetic crash after the bank call');
        });
      } else {
        await crash(store, secondKey);
      }
      let called = false;
      const result = await h.open().withAccount(accountKey, window, async () => {
        called = true;
      });
      expectSafeDiagnostic(result as { kind: string }).toEqual(recoveryRequired);
      expect({ called, runs: await h.runs(accountKey) }).toEqual({ called: false, runs: [] });
      expect(
        await syncAccount(h.open(), { accountKey, ...window }, async () => {
          throw new Error('Reader must not be called');
        }),
      ).toEqual(recoveryRequired);
    });
  });

  test.skipIf(skip)('recovery closes an open login journal and the unfinished runs of every account, and halts the login', async () => {
    await run(async (h) => {
      const store = h.open();
      await commitRows(store, [first]);
      await store.withLogin(contractLogin, async (tx) => {
        await crash(store);
        await crash(store, secondKey);
        await tx.openJournal();
        throw new Error('bank call crashed');
      });
      expect(await store.recoverInterruptedRun(contractLogin, acknowledge)).toEqual({ kind: 'recovered' });
      expect(await store.recoverInterruptedRun(contractLogin, acknowledge)).toEqual({ kind: 'notNeeded' });
      expect({ first: await h.runs(accountKey), second: await h.runs(secondKey) }).toEqual({
        first: ['complete', 'interrupted'],
        second: ['interrupted'],
      });
      expect(await state(store)).toEqual({ ...committedState([first]), authHalted: true });
      expect((await state(store, secondKey)).authHalted).toBe(true);
      expect(await snapshot(h.open())).toEqual({ authHalted: true, session: 'fixture-session', interrupted: false });
      expect(await h.loginRow()).toEqual({ authHalted: true, sealed: true, journalOpen: false });
    });
  });

  test.skipIf(skip)('resetAuth works per login and leaves another login halted', async () => {
    await run(async (h) => {
      const store = h.open();
      const other = h.open([otherLoginAccount]);
      await commitRows(store, [first]);
      expect(await halt(store, secondKey)).toBe('halted');
      expect(await halt(other, otherLoginAccount.accountKey)).toBe('halted');
      expect(await store.resetAuth(otherLogin)).toEqual(mismatch);
      expect(await store.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
      expect(await state(store)).toEqual({ ...committedState([first]), session: null });
      expect((await state(store, secondKey)).authHalted).toBe(false);
      expect((await state(other, otherLoginAccount.accountKey)).authHalted).toBe(true);
    });
  });

  test.skipIf(skip)('resetAuth keeps a readable session and with discardSession discards it, keeping the checkpoint', async () => {
    await run(async (h) => {
      const store = h.open();
      await commitRows(store, [first]);
      const before = await state(store);
      expect(before.session).toBe('fixture-session');
      expect(await store.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
      expect(await state(store)).toEqual(before);
      expect(await store.resetAuth(contractLogin, { discardSession: true })).toEqual({ kind: 'reset' });
      expect(await state(store)).toEqual({ ...before, session: null });
      expect(await store.resetAuth(contractLogin, { discardSession: true })).toEqual({ kind: 'reset' });
      expect(await h.runs(accountKey)).toEqual(['complete']);
      expect(await h.stored(accountKey)).toMatchObject({ bookings: 1, balances: 1, through: window.to });
    });
  });

  test.skipIf(skip)('a new session key gives sessionUnreadable for every account of the login until one resetAuth clears it', async () => {
    await run(async (h) => {
      const store = h.open();
      await commitRows(store, [first]);
      await commitRows(store, [secondFirst], secondKey);
      const unreadable = { kind: 'failed', reason: 'sessionUnreadable' } as const;
      const rekeyed = h.open(undefined, { sessionKey: 'second' });
      for (const key of [accountKey, secondKey]) {
        let called = false;
        const result = await rekeyed.withAccount(key, window, async () => {
          called = true;
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual(unreadable);
        expect(called).toBe(false);
      }
      expect(await rekeyed.withLogin(contractLogin, async () => 'ran')).toEqual(unreadable);
      expect(await rekeyed.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
      expect(await state(rekeyed)).toEqual({ ...committedState([first]), session: null });
      expect(await state(rekeyed, secondKey)).toEqual({ ...committedState([secondFirst]), session: null });
      expect(await rekeyed.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
      expect(await h.loginRow()).toEqual({ authHalted: false, sealed: false, journalOpen: false });
      expect({ first: await h.runs(accountKey), second: await h.runs(secondKey) }).toEqual({ first: ['complete'], second: ['complete'] });
    });
  });

  test.skipIf(skip)('an empty account list with a login bank code allows only the login operations', async () => {
    await run(async (h) => {
      const login = h.open([], { loginBankCode: contractLogin });
      expect(await login.withLogin(contractLogin, async (tx) => ({ state: tx.state, interrupted: tx.interrupted }))).toEqual({
        state: { authHalted: false, session: null },
        interrupted: false,
      });
      expect(await login.withLogin(otherLogin, async () => 'ran')).toEqual(mismatch);
      expect(await login.recoverInterruptedRun(otherLogin, acknowledge)).toEqual(mismatch);
      expect(await login.withLogin(' ', async () => 'ran')).toEqual({ kind: 'failed', reason: 'invalidWindow' });
      expect(await login.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
      expect(await login.recoverInterruptedRun(contractLogin, acknowledge)).toEqual({ kind: 'notNeeded' });
      expect(await login.withAccount(accountKey, null, async () => 'ran')).toEqual(mismatch);
      expect(await h.keys()).toEqual({ logins: [contractLogin], accounts: [] });
    });
  });

  test.skipIf(skip)('an account key stored under another login gives accountKeyMismatch', async () => {
    await run(async (h) => {
      const other = h.open([{ ...account, bankCode: otherLogin, iban: otherLoginAccount.iban }]);
      expect(await other.withLogin(otherLogin, async () => 'stored')).toBe('stored');
      const login = h.open([account]);
      expect(await login.withAccount(accountKey, window, async () => 'ran')).toEqual(mismatch);
      expect(await h.runs(accountKey)).toEqual([]);
    });
  });

  test.skipIf(skip)(
    'a new account key for an IBAN another account of the login already has gives accountKeyMismatch and writes nothing',
    async () => {
      await run(async (h) => {
        await commitRows(h.open([account]), [first]);
        const renamed = h.open([{ ...account, accountKey: 'store-test-renamed' }]);
        let called = false;
        const outcomes = {
          account: await renamed.withAccount('store-test-renamed', window, async () => {
            called = true;
          }),
          login: await renamed.withLogin(contractLogin, async () => {
            called = true;
          }),
        };
        expect({ outcomes, called }).toEqual({ outcomes: { account: mismatch, login: mismatch }, called: false });
        expect((await h.keys()).accounts).toEqual([accountKey]);
        expect(await h.runs(accountKey)).toEqual(['complete']);
        expect(await h.stored(accountKey)).toMatchObject({ bookings: 1, balances: 1 });
      });
    },
  );

  test.skipIf(skip)('a lost login transaction stops the next account before its transaction and keeps the first checkpoint', async () => {
    await run(async (h) => {
      const store = h.open();
      let called = false;
      let next: unknown = 'not started';
      await store.withLogin(contractLogin, async () => {
        await commitRows(store, [first]);
        await h.loseLogin(store);
        next = await store.withAccount(secondKey, window, async () => {
          called = true;
          return 'read';
        });
      });
      expect({ next, called }).toEqual({ next: stateWriteFailed, called: false });
      expect({ first: await h.runs(accountKey), second: await h.runs(secondKey) }).toEqual({ first: ['complete'], second: [] });
      expect(await h.stored(accountKey)).toMatchObject({ bookings: 1, balances: 1, through: window.to });
    });
  });
});
