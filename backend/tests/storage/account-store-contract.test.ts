import { describe, expect, test } from 'bun:test';
import type { AccountState, AccountTransaction, BankStore, CommittedState, Delivery, StoredBooking } from '../../src/banking/account-store';
import type { StoreAccount } from '../../src/banking/account-store-checks';
import { ValidationError } from '../../src/banking/fints/checks';
import type { Booking, PendingEntry, ReadAccount } from '../../src/banking/fints/types';
import { stateDigest } from '../../src/banking/state-values';
import { syncAccount } from '../../src/banking/sync';
import {
  account,
  accountKey,
  balance,
  balanceEvidence,
  big,
  booking,
  committedState,
  delivery,
  first,
  rejectionOf,
  second,
  secondAccount,
  third,
  window,
} from '../fixtures/postgres-store';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import { contractLogin, otherLogin, otherLoginAccount, type StoreHarness, storeHarnesses } from '../fixtures/store-contract';

const acknowledge = { acknowledgeUnknownOutcome: true } as const;
const readWindow = { accountKey, ...window } as const;
const busy = { kind: 'busy' } as const;
const recoveryRequired = { kind: 'recoveryRequired', reason: 'interruptedRun' } as const;
const stateWriteFailed = { kind: 'failed', reason: 'stateWriteFailed' } as const;
const writeFailed = { reason: 'stateWriteFailed', message: '' } as const;
const empty = { bookings: 0, balances: 0, through: null, pending: [], closings: [] };
const fourth = booking({ bookingDate: '2026-01-21', amountMinor: 7n, occurrence: 1 });
const closing = { day: window.to, amountMinor: big, currency: 'EUR' } as const;

const purchase: Booking = {
  bookingDate: '2026-01-11',
  valueDate: '2026-01-12',
  entryStatus: 'booked',
  amountMinor: -155n,
  currency: 'EUR',
  description: 'unique fixture transaction text',
  bankReference: 'unique fixture bank reference',
};
const read: ReadAccount = async (request) => ({
  kind: 'complete',
  session: 'fixture-session',
  pending: [],
  bookings: [purchase],
  balance: { kind: 'booked', amountMinor: big, currency: 'EUR', observedAt: '2026-01-31T00:00:00.000Z' },
  closingBalance: { day: request.to, amountMinor: big, currency: 'EUR' },
});
const twins: ReadAccount = async (request, session) => {
  const result = await read(request, session);
  if (result.kind !== 'complete') throw new Error('Fixture did not complete');
  return { ...result, bookings: [purchase, purchase] };
};

const held: PendingEntry = {
  bookingDate: '2026-01-30',
  valueDate: '2026-01-31',
  amountMinor: -2500n,
  currency: 'EUR',
  bankReference: 'fixture pending reference',
  description: 'fixture pending text',
};
const queued: PendingEntry = { bookingDate: '2026-02-01', amountMinor: 300n, currency: 'EUR' };
const valueOnly: PendingEntry = { valueDate: '2026-02-02', amountMinor: -424_242n, currency: 'EUR' };
const blank: PendingEntry = { bookingDate: '2026-01-29', amountMinor: 0n, currency: 'EUR', description: '', bankReference: '' };

function withCommitted(state: AccountState, patch: Partial<CommittedState>): AccountState {
  if (!state.committed) throw new Error('no committed state');
  return { ...state, committed: { ...state.committed, ...patch } };
}

function full(rows: readonly StoredBooking[], pending?: readonly PendingEntry[]): Delivery {
  return { ...delivery(rows), closingBalance: closing, ...(pending === undefined ? {} : { pending }) };
}

async function commitRows(store: BankStore, rows: readonly StoredBooking[], sent: Delivery = delivery(rows)) {
  expect(
    await store.withAccount(accountKey, window, async (tx) => {
      await tx.commit(committedState(rows), sent);
      return 'committed';
    }),
  ).toBe('committed');
}

async function state(store: BankStore, key = accountKey): Promise<AccountState> {
  const result = await store.withAccount(key, null, async (tx) => tx.state);
  if ('kind' in result) throw new Error(`state unreadable: ${result.kind}`);
  return result;
}

function attempt(store: BankStore, next: AccountState, sent?: Delivery) {
  return store.withAccount(accountKey, window, (tx) => rejectionOf(tx.commit(next, sent)));
}

async function interrupt(store: BankStore, op: (tx: AccountTransaction) => Promise<unknown> = async () => {}) {
  const result = await store.withAccount(accountKey, window, async (tx) => {
    await op(tx);
    throw new Error('Synthetic crash after the reader started');
  });
  expectSafeDiagnostic(result as { kind: string }).toEqual(stateWriteFailed);
}

describe.each(storeHarnesses)('%s account contract', (_name, withHarness, skip) => {
  const run = (body: (h: StoreHarness) => Promise<void>) => withHarness(body);

  test.skipIf(skip)('another store is busy at once while a run holds the account, then the run completes', async () => {
    await run(async (h) => {
      const holder = h.open();
      const other = h.open();
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const holding = syncAccount(holder, readWindow, async (request, session) => {
        entered.resolve();
        await release.promise;
        return read(request, session);
      });
      await entered.promise;
      let called = false;
      const started = performance.now();
      const seen = {
        sync: await syncAccount(other, readWindow, async (request) => {
          called = true;
          return read(request);
        }),
        account: await other.withAccount(accountKey, window, async () => {
          called = true;
        }),
        reset: await other.resetAuth(contractLogin),
        recovery: await other.recoverInterruptedRun(contractLogin, acknowledge),
      };
      const elapsed = performance.now() - started;
      release.resolve();
      expect({ seen, called }).toEqual({ seen: { sync: busy, account: busy, reset: busy, recovery: busy }, called: false });
      expect(elapsed).toBeLessThan(2000);
      expect(await holding).toMatchObject({ kind: 'complete', added: 1 });
      expect(await h.runs(accountKey)).toEqual(['complete']);
      expect(await syncAccount(other, readWindow, read)).toMatchObject({ kind: 'complete', added: 0 });
    });
  });

  test.skipIf(skip)(
    'an interrupted run requires deliberate recovery, which halts the login and keeps the checkpoint, and a reset restores reads',
    async () => {
      await run(async (h) => {
        const store = h.open();
        expect(await syncAccount(store, readWindow, twins)).toMatchObject({ kind: 'complete', added: 2 });
        const before = await state(store);
        const kept = await h.stored(accountKey);
        await interrupt(store);
        let called = false;
        const observe: ReadAccount = async (request, session) => {
          called = true;
          return twins(request, session);
        };
        expectSafeDiagnostic(await syncAccount(h.open(), readWindow, observe)).toEqual(recoveryRequired);
        expectSafeDiagnostic(await store.resetAuth(contractLogin)).toEqual(recoveryRequired);
        expect(await store.resetAuth(contractLogin, { discardSession: true })).toEqual(recoveryRequired);
        expectSafeDiagnostic(await store.recoverInterruptedRun('different-account', acknowledge)).toEqual({
          kind: 'failed',
          reason: 'accountKeyMismatch',
        });
        const noAcknowledgement = JSON.parse('{"acknowledgeUnknownOutcome":false}');
        expectSafeDiagnostic(await store.recoverInterruptedRun(contractLogin, noAcknowledgement)).toEqual({
          kind: 'failed',
          reason: 'recoveryAcknowledgementRequired',
        });
        expect({ called, stored: await h.stored(accountKey), runs: await h.runs(accountKey) }).toEqual({
          called: false,
          stored: kept,
          runs: ['complete', null],
        });

        const recoveries = await Promise.all(
          [store, h.open()].map((candidate) => candidate.recoverInterruptedRun(contractLogin, acknowledge)),
        );
        expect(recoveries.filter(({ kind }) => kind === 'recovered')).toHaveLength(1);
        expect(recoveries.every(({ kind }) => kind === 'recovered' || kind === 'busy' || kind === 'notNeeded')).toBe(true);
        expect(await store.recoverInterruptedRun(contractLogin, acknowledge)).toEqual({ kind: 'notNeeded' });
        expect(await state(store)).toEqual({ ...before, authHalted: true });
        expectSafeDiagnostic(await syncAccount(store, readWindow, observe)).toEqual({ kind: 'authHalted' });
        expect(called).toBe(false);
        expect(await store.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
        expect(await state(store)).toEqual({ ...before, session: null });
        expect(await syncAccount(store, readWindow, twins)).toMatchObject({ kind: 'complete', added: 0 });
        expect(await h.runs(accountKey)).toEqual(['complete', 'interrupted', 'noChange', 'complete']);
      });
    },
  );

  test.skipIf(skip)(
    'an op that commits and then throws keeps nothing, leaves the run open, and recovery keeps the previous checkpoint',
    async () => {
      await run(async (h) => {
        const store = h.open();
        await commitRows(store, [first, second]);
        const before = await state(store);
        const kept = await h.stored(accountKey);
        await interrupt(store, (tx) =>
          tx.commit(committedState([first, second, third], 'fixture-session-new'), full([first, second, third], [held])),
        );
        expect({ stored: await h.stored(accountKey), runs: await h.runs(accountKey) }).toEqual({ stored: kept, runs: ['complete', null] });
        expect(await h.open().withAccount(accountKey, window, async () => 'ran')).toEqual(recoveryRequired);
        expect(await store.recoverInterruptedRun(contractLogin, acknowledge)).toEqual({ kind: 'recovered' });
        expect(await state(store)).toEqual({ ...before, authHalted: true });
      });
    },
  );

  test.skipIf(skip)('an interruption during an auth reset cannot clear the previous rejection', async () => {
    await run(async (h) => {
      const store = h.open();
      expectSafeDiagnostic(
        await syncAccount(store, readWindow, async () => ({ kind: 'failed', authRejected: true, reason: 'loginRejected' })),
      ).toEqual({ kind: 'authHalted', reason: 'loginRejected' });
      expect(await store.recoverInterruptedRun(contractLogin, acknowledge)).toEqual({ kind: 'notNeeded' });
      expectSafeDiagnostic(await syncAccount(store, readWindow, read)).toEqual({ kind: 'authHalted' });
      await interrupt(store, (tx) => tx.commit({ ...tx.state, authHalted: false }));
      expectSafeDiagnostic(await syncAccount(store, readWindow, read)).toEqual(recoveryRequired);
      expect(await store.recoverInterruptedRun(contractLogin, acknowledge)).toEqual({ kind: 'recovered' });
      expectSafeDiagnostic(await syncAccount(store, readWindow, read)).toEqual({ kind: 'authHalted' });
    });
  });

  test.skipIf(skip)(
    'a commit that does not match what the store reads back is rejected, writes nothing, finishes the run as rejected and leaves the account usable',
    async () => {
      await run(async (h) => {
        const store = h.open();
        const fresh: [AccountState, Delivery?][] = [
          [committedState([first])],
          [committedState([]), delivery([first])],
          [committedState([first, fourth]), delivery([first])],
          [committedState([first]), delivery([first, fourth])],
          [committedState([{ ...first, textDigest: third.textDigest }]), delivery([first])],
          [committedState([first]), { ...delivery([first]), balance: { ...balance, amountMinor: 1n } }],
          [
            withCommitted(committedState([first]), { balance: { ...balanceEvidence, observedAt: '2026-01-31' } }),
            { ...delivery([first]), balance: { ...balance, observedAt: '2026-01-31' } },
          ],
        ];
        for (const [next, sent] of fresh) expect(await attempt(store, next, sent)).toEqual(writeFailed);
        expect(await state(store)).toEqual({ authHalted: false, session: null, committed: null });
        expect(await h.stored(accountKey)).toEqual(empty);

        await commitRows(store, [first, second], full([first, second], [held]));
        const before = await state(store);
        const kept = await h.stored(accountKey);
        const committed = before.committed;
        if (!committed) throw new Error('no committed state');
        const clash = { ...booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }), matchKey: first.matchKey };
        const doubled = committed.rows.map((row) => ({ ...row, occurrences: [...row.occurrences, ...row.occurrences] }));
        const later: [AccountState, Delivery?][] = [
          [withCommitted(before, { through: '2026-02-28' })],
          [withCommitted(before, { rows: [] }), full([first, second], [queued])],
          [withCommitted(before, { balance: { ...committed.balance, amountMinor: '1' } }), full([first, second], [queued])],
          [{ ...before, committed: null, session: 'kept' }],
          [withCommitted(before, { rows: doubled }), full([first, second], [queued])],
          [committedState([first, second, third, clash], 'fixture-session-new'), full([third, clash], [queued])],
        ];
        for (const [next, sent] of later) {
          expect(await attempt(store, next, sent)).toEqual(writeFailed);
          expect(await state(store)).toEqual(before);
          expect(await h.stored(accountKey)).toEqual(kept);
        }
        expect(kept).toMatchObject({ bookings: 2, balances: 1, through: window.to, pending: [held], closings: [closing] });
        const halted = await store.withAccount(accountKey, window, async (tx) => {
          await tx.commit({ ...tx.state, authHalted: true });
          return tx.state;
        });
        expect(halted).toEqual(before);
        expect(await store.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
        expect(await h.runs(accountKey)).toEqual([
          ...fresh.map(() => 'rejected'),
          'complete',
          ...later.map(() => 'rejected'),
          'stateUpdated',
        ]);
      });
    },
  );

  test.skipIf(skip)('a rejection the op did not wait for fails the run, writes nothing and requires recovery', async () => {
    await run(async (h) => {
      const store = h.open();
      const result = await store.withAccount(accountKey, window, async (tx) => {
        void tx.commit(committedState([first]), delivery([first, third])).catch(() => {});
        return 'returned early';
      });
      expectSafeDiagnostic(result as { kind: string }).toEqual(stateWriteFailed);
      expect({ stored: await h.stored(accountKey), runs: await h.runs(accountKey) }).toEqual({ stored: empty, runs: [null] });
      expect(await store.resetAuth(contractLogin)).toEqual(recoveryRequired);
    });
  });

  test.skipIf(skip)('a lost commit fails the run after the op finished, keeps everything stored and requires recovery', async () => {
    await run(async (h) => {
      const store = h.open();
      await commitRows(store, [first], full([first], [held]));
      const kept = await h.stored(accountKey);
      let rejection: unknown;
      const result = await store.withAccount(accountKey, window, async (tx) => {
        await h.loseCommit(store);
        rejection = await rejectionOf(tx.commit(committedState([first, third]), full([first, third], [queued])));
        return 'returned';
      });
      expect(rejection).toEqual(writeFailed);
      expectSafeDiagnostic(result as { kind: string }).toEqual(stateWriteFailed);
      expect(await h.open().withAccount(accountKey, window, async () => 'ran')).toEqual(recoveryRequired);
      expect({ stored: await h.stored(accountKey), runs: await h.runs(accountKey) }).toEqual({ stored: kept, runs: ['complete', null] });
      expect(kept).toMatchObject({ bookings: 1, through: window.to, pending: [held], closings: [closing] });
    });
  });

  test.skipIf(skip)('a second commit and a commit after the op returned are rejected, and the first commit stands', async () => {
    await run(async (h) => {
      const store = h.open();
      let late: AccountTransaction['commit'] = async () => {};
      const second = await store.withAccount(accountKey, window, async (tx) => {
        late = tx.commit;
        await tx.commit(committedState([first]), delivery([first]));
        return rejectionOf(tx.commit(committedState([first, third]), delivery([first, third])));
      });
      expect(second).toEqual(writeFailed);
      expect(await rejectionOf(late(committedState([first, third]), delivery([first, third])))).toEqual(writeFailed);
      let idle: AccountTransaction['commit'] = async () => {};
      expect(
        await store.withAccount(accountKey, window, async (tx) => {
          idle = tx.commit;
          return 'returned';
        }),
      ).toBe('returned');
      expect(await rejectionOf(idle(committedState([first, third]), delivery([first, third])))).toEqual(writeFailed);
      expect(await state(store)).toEqual(committedState([first]));
      expect(await h.stored(accountKey)).toMatchObject({ bookings: 1, balances: 1 });
      expect(await h.runs(accountKey)).toEqual(['complete', 'noChange']);
    });
  });

  test.skipIf(skip)(
    'an invalid key or window, another account key or a stored account with another IBAN is refused before any run',
    async () => {
      await run(async (h) => {
        const store = h.open();
        const invalidWindow = { kind: 'failed', reason: 'invalidWindow' } as const;
        const mismatch = { kind: 'failed', reason: 'accountKeyMismatch' } as const;
        expect({
          reset: await store.resetAuth(' '),
          recovery: await store.recoverInterruptedRun(' ', acknowledge),
          key: await store.withAccount(' ', window, async () => 'ran'),
          reversed: await store.withAccount(accountKey, { from: '2026-02-01', to: '2026-01-01' }, async () => 'ran'),
        }).toEqual({ reset: invalidWindow, recovery: invalidWindow, key: invalidWindow, reversed: invalidWindow });
        expect({
          account: await store.withAccount('another-account', window, async () => 'ran'),
          reset: await store.resetAuth('another-account'),
          recovery: await store.recoverInterruptedRun('another-account', acknowledge),
        }).toEqual({ account: mismatch, reset: mismatch, recovery: mismatch });
        expect(await h.runs(accountKey)).toEqual([]);
        await commitRows(store, [first, second, third]);
        const moved = h.open([{ ...account, iban: secondAccount.iban }]);
        expect(await moved.withAccount(accountKey, window, async () => 'ran')).toEqual(mismatch);
        expect(await h.runs(accountKey)).toEqual(['complete']);
      });
    },
  );

  test.skipIf(skip)('a misconfigured store answers invalidProfile to every operation and writes nothing', async () => {
    await run(async (h) => {
      const misuses: [string, readonly StoreAccount[], string | undefined][] = [
        ['an invalid IBAN', [{ ...account, iban: 'not an iban' }], undefined],
        ['duplicate account keys', [account, { ...secondAccount, accountKey }], undefined],
        ['mixed bank codes', [account, otherLoginAccount], undefined],
        ['a login bank code other than the accounts', [account], otherLogin],
        ['an empty list without a login bank code', [], undefined],
        ['a malformed login bank code', [], '5001051'],
      ];
      const invalid = { kind: 'failed', reason: 'invalidProfile' } as const;
      for (const [name, accounts, loginBankCode] of misuses) {
        const store = h.open(accounts, loginBankCode === undefined ? {} : { loginBankCode });
        const outcomes = {
          key: await store.withAccount(' ', window, async () => 'ran'),
          account: await store.withAccount(accountKey, window, async () => 'ran'),
          login: await store.withLogin(contractLogin, async () => 'ran'),
          reset: await store.resetAuth(contractLogin),
          recovery: await store.recoverInterruptedRun(contractLogin, acknowledge),
        };
        expect({ name, outcomes }).toEqual({
          name,
          outcomes: {
            key: { kind: 'failed', reason: 'invalidWindow' },
            account: invalid,
            login: invalid,
            reset: invalid,
            recovery: invalid,
          },
        });
      }
      expect(await h.keys()).toEqual({ logins: [], accounts: [] });
    });
  });

  test.skipIf(skip)('an op that throws fails with the store reason, keeps its in-flight commit out and leaves the run open', async () => {
    await run(async (h) => {
      const cases = [
        [() => new Error('private op text'), 'stateWriteFailed'],
        [() => new ValidationError('accountKeyMismatch'), 'accountKeyMismatch'],
        [() => new ValidationError('stateUnreadable'), 'stateUnreadable'],
        [() => new ValidationError('sessionUnreadable'), 'sessionUnreadable'],
        [() => new ValidationError('sessionFormatUnknown'), 'sessionFormatUnknown'],
        [() => new ValidationError('transportFailed'), 'stateWriteFailed'],
      ] as const;
      const store = h.open();
      for (const [error, reason] of cases) {
        const result = await store.withAccount(accountKey, window, async (tx) => {
          void tx.commit(committedState([first]), delivery([first])).catch(() => {});
          throw error();
        });
        expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason });
        expect(await store.resetAuth(contractLogin)).toEqual(recoveryRequired);
        expect(await h.stored(accountKey)).toEqual(empty);
        expect(await store.recoverInterruptedRun(contractLogin, acknowledge)).toEqual({ kind: 'recovered' });
        expect(await store.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
      }
      expect(await h.runs(accountKey)).toEqual(cases.map(() => 'interrupted'));
    });
  });

  test.skipIf(skip)(
    'a later delivery of a known booking ID updates only its text, digests and last-seen run, and the state round-trips through a new store',
    async () => {
      await run(async (h) => {
        await commitRows(h.open(), [first, { ...second, counterparty: 'Fixture merchant' }, third]);
        const changed = {
          ...second,
          amountMinor: 1n,
          valueDate: '2026-01-20',
          description: 'shop changed',
          counterparty: 'Fixture payee',
          textDigest: stateDigest(['text', null, 'shop changed']),
        };
        expect(
          await h.open().withAccount(accountKey, window, async (tx) => {
            expect(tx.state).toEqual(committedState([first, second, third]));
            await tx.commit(committedState([first, changed, third]), delivery([first, changed, third], 0));
            return 'again';
          }),
        ).toBe('again');
        expect(await state(h.open())).toEqual(committedState([first, changed, third]));
        expect(await h.booking(second.id)).toEqual({
          amountMinor: -155n,
          valueDate: '2026-01-11',
          description: 'shop changed',
          counterparty: 'Fixture payee',
          firstSeenRun: 1,
          lastSeenRun: 2,
        });
        expect(await h.booking(third.id)).toMatchObject({ amountMinor: big, counterparty: null, firstSeenRun: 1, lastSeenRun: 2 });
        expect(await h.stored(accountKey)).toMatchObject({ bookings: 3, balances: 2 });
      });
    },
  );

  test.skipIf(skip)('committed rows in another order than the store reads them are accepted', async () => {
    await run(async (h) => {
      const store = h.open();
      const ordered = committedState([first, second, third]);
      const reversed = withCommitted(ordered, { rows: [...(ordered.committed?.rows ?? [])].reverse() });
      expect(
        await store.withAccount(accountKey, window, async (tx) => {
          await tx.commit(reversed, delivery([second, third, first]));
          return 'ok';
        }),
      ).toBe('ok');
      expect(await state(store)).toEqual(ordered);
    });
  });

  test.skipIf(skip)('a delivery without a balance is refused while none is saved and otherwise keeps the latest snapshot', async () => {
    await run(async (h) => {
      const store = h.open();
      expect(await attempt(store, committedState([first]), { bookings: [first], added: 1 })).toEqual(writeFailed);
      expect(await h.stored(accountKey)).toEqual(empty);
      await commitRows(store, [first, third]);
      await commitRows(store, [first, second, third], { bookings: [second], added: 1 });
      expect(await state(h.open())).toEqual(committedState([first, second, third]));
      expect(await h.stored(accountKey)).toMatchObject({ bookings: 3, balances: 1 });
      expect(await h.runs(accountKey)).toEqual(['rejected', 'complete', 'complete']);
    });
  });

  test.skipIf(skip)(
    'a delivery needs a run, and one whose closing day is not the run window end is refused and saves nothing',
    async () => {
      await run(async (h) => {
        const store = h.open();
        await commitRows(store, [first, second]);
        const rows = [first, second, third];
        const kept = await h.stored(accountKey);
        const outside = await store.withAccount(accountKey, null, (tx) => rejectionOf(tx.commit(committedState(rows), full(rows))));
        expect(outside).toEqual(writeFailed);
        const commitClosing = (day: string) =>
          store.withAccount(accountKey, window, (tx) =>
            rejectionOf(tx.commit(committedState(rows), { ...delivery(rows), closingBalance: { ...closing, day } })),
          );
        expect(await commitClosing('2026-01-30')).toEqual(writeFailed);
        expect(await h.stored(accountKey)).toEqual(kept);
        expect(await state(store)).toEqual(committedState([first, second]));
        expect(await commitClosing(window.to)).toBe('resolved');
        expect((await h.stored(accountKey)).closings).toEqual([closing]);
        expect(await h.runs(accountKey)).toEqual(['complete', 'rejected', 'complete']);
      });
    },
  );

  test.skipIf(skip)(
    'a complete delivery replaces the pending entries in delivered order and adds its closing row; nothing else touches either',
    async () => {
      await run(async (h) => {
        const store = h.open();
        const rows = [first, second, third];
        const extra = { ...held, entryStatus: 'pending', note: 'fixture extra field' } as PendingEntry;
        const sent = [extra, valueOnly];
        await commitRows(store, rows, full(rows, sent));
        sent.push(queued);
        expect((await h.stored(accountKey)).pending).toEqual([held, valueOnly]);
        await commitRows(store, rows, full(rows, [valueOnly, blank, held]));
        const replaced = await h.stored(accountKey);
        expect(replaced).toMatchObject({ pending: [valueOnly, blank, held], closings: [closing, closing] });

        const withFourth = [...rows, fourth];
        await commitRows(store, withFourth, { bookings: [fourth], added: 1 });
        expect(await store.withAccount(accountKey, window, async () => 'read only')).toBe('read only');
        expect(await syncAccount(store, readWindow, async () => ({ kind: 'incomplete', reason: 'pendingIncomplete' }))).toEqual({
          kind: 'incomplete',
          reason: 'pendingIncomplete',
        });
        expect(
          await store.withAccount(accountKey, null, async (tx) => {
            await tx.commit({ ...tx.state, authHalted: true });
            return 'halted';
          }),
        ).toBe('halted');
        expect(await store.resetAuth(contractLogin)).toEqual({ kind: 'reset' });
        expect(await h.stored(accountKey)).toEqual({ ...replaced, bookings: 4 });

        await commitRows(store, withFourth, full(withFourth, []));
        expect(await h.stored(accountKey)).toMatchObject({ bookings: 4, balances: 3, pending: [], closings: [closing, closing, closing] });
        expect(await h.runs(accountKey)).toEqual(['complete', 'complete', 'complete', 'noChange', 'noChange', 'complete']);
      });
    },
  );

  test.skipIf(skip)(
    'a delivery with an invalid booking, pending entry or closing balance is refused and keeps everything stored',
    async () => {
      await run(async (h) => {
        const store = h.open();
        const rows = [first, second, third];
        await commitRows(store, rows, full(rows, [held]));
        const kept = await h.stored(accountKey);
        const bookings: StoredBooking[] = [
          booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }, 'EURO'),
          booking({ bookingDate: '2026-01-20', amountMinor: 1n, occurrence: 1 }, 'USD'),
          { ...fourth, entryStatus: 'pending' } as unknown as StoredBooking,
          { ...fourth, bookingDate: '2026-02-30' },
          { ...fourth, valueDate: '20260105' },
          { ...fourth, occurrence: 0 },
          { ...fourth, occurrence: 1.5 },
          { ...fourth, id: 'x' },
          { ...fourth, matchKey: 'x' },
          { ...fourth, textDigest: 'X'.repeat(64) },
          { ...fourth, referenceDigest: '' },
          { ...fourth, amountMinor: 5 as unknown as bigint },
        ];
        const pending: unknown[] = [
          [{ ...held, currency: 'USD' }],
          [{ ...held, currency: 'EURO' }],
          [{ ...held, currency: 'eur' }],
          [{ amountMinor: 1n, currency: 'EUR' }],
          [{ ...held, amountMinor: 1 }],
          [{ ...held, bookingDate: '2026-02-30' }],
          [{ ...valueOnly, valueDate: '20260202' }],
          [{ ...valueOnly, bookingDate: null }],
          [{ ...held, description: 7 }],
          [{ ...held, bankReference: 7 }],
          [{ ...held, bankReference: null }],
          [held, null],
          [{ ...held, currency: 'USD' }, valueOnly],
          { 0: held },
          { 0: held, length: 1 },
          null,
        ];
        const closings: unknown[] = [
          { ...closing, currency: 'USD' },
          { ...closing, currency: 'eur' },
          { ...closing, currency: 'EURO' },
          { ...closing, day: '2026-02-30' },
          { ...closing, day: '20260131' },
          { ...closing, amountMinor: -1 },
          { ...closing, amountMinor: '-1' },
          null,
          [closing.day, closing.amountMinor, closing.currency],
        ];
        const attempts: [AccountState, Delivery][] = [
          ...bookings.map((invalid): [AccountState, Delivery] => [committedState([...rows, invalid]), full([invalid])]),
          ...pending.map((entries): [AccountState, Delivery] => [
            committedState(rows),
            { ...full(rows), pending: entries as PendingEntry[] },
          ]),
          ...closings.map((balanceOfDay): [AccountState, Delivery] => [
            committedState(rows),
            { ...full(rows), closingBalance: balanceOfDay } as unknown as Delivery,
          ]),
        ];
        for (const [next, sent] of attempts) {
          expect(await attempt(store, next, sent)).toEqual(writeFailed);
          expect(await h.stored(accountKey)).toEqual(kept);
        }
        expect(await h.runs(accountKey)).toEqual(['complete', ...attempts.map(() => 'rejected')]);
      });
    },
  );
});
