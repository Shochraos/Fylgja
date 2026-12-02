import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type {
  AccountFailure,
  AccountState,
  AccountStore,
  AccountTransaction,
  BookingEvidence,
  BookingOccurrence,
  DateRange,
  Delivery,
  RecoveryResult,
  StoreFailure,
} from '../banking/account-store';
import { isRecord, isUnknownArray, requireValid, ValidationError } from '../banking/fints/checks';
import type { FailureReason } from '../banking/fints/types';
import { isAccountKey, isCurrency, isDate, isObservationTime, isSession } from '../banking/state-values';
import type { Database } from './database';
import { accounts, balanceSnapshots, bookings, syncRuns, syncState } from './schema';
import { openSession, sealSession } from './session-cipher';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Stage = { current: 'read' | 'write' };

interface StoreAccount {
  readonly accountKey: string;
  readonly bankCode: string;
  readonly iban: string;
  readonly currency: string;
}

const thrownReasons: readonly FailureReason[] = ['stateUnreadable', 'stateWriteFailed', 'accountKeyMismatch'];
const emptyState: AccountState = Object.freeze({ authHalted: false, session: null, committed: null });

function failed(reason: FailureReason): StoreFailure {
  return { kind: 'failed', reason };
}

function reasonFor(error: unknown, stage: Stage): FailureReason {
  if (error instanceof ValidationError && thrownReasons.includes(error.reason)) return error.reason;
  return stage.current === 'read' ? 'stateUnreadable' : 'stateWriteFailed';
}

function isWindow(window: DateRange | null): boolean {
  return window === null || (isRecord(window) && isDate(window.from) && isDate(window.to) && window.from <= window.to);
}

function isProfile({ accountKey, bankCode, iban, currency }: StoreAccount): boolean {
  return isAccountKey(accountKey) && /^\d{8}$/.test(bankCode) && /^[A-Z]{2}\d{2}[A-Z0-9]{1,30}$/.test(iban) && isCurrency(currency);
}

function isNextState(next: AccountState): boolean {
  if (!isRecord(next) || typeof next.authHalted !== 'boolean') return false;
  if (next.session !== null && !isSession(next.session)) return false;
  const committed = next.committed;
  if (committed === null) return next.session === null;
  if (!isRecord(committed) || !isRecord(committed.window)) return false;
  const { window, through } = committed;
  return isDate(window.from) && isDate(window.to) && isDate(through) && window.from <= window.to && window.to <= through;
}

function isDelivery(delivery: Delivery): boolean {
  return (
    isRecord(delivery) &&
    isUnknownArray(delivery.bookings) &&
    Number.isSafeInteger(delivery.added) &&
    delivery.added >= 0 &&
    delivery.added <= delivery.bookings.length &&
    isRecord(delivery.balance) &&
    typeof delivery.balance.amountMinor === 'bigint' &&
    isObservationTime(delivery.balance.observedAt)
  );
}

export class PostgresAccountStore implements AccountStore {
  readonly #db: Database;
  readonly #key: CryptoKey;
  readonly #account: StoreAccount;
  #accountId: Promise<string> | undefined;

  constructor(db: Database, sessionKey: CryptoKey, account: StoreAccount) {
    this.#db = db;
    this.#key = sessionKey;
    this.#account = Object.freeze({ ...account });
  }

  #precheck(accountKey: string): StoreFailure | undefined {
    if (!isAccountKey(accountKey)) return failed('invalidWindow');
    if (!isProfile(this.#account)) return failed('invalidProfile');
    if (accountKey !== this.#account.accountKey) return failed('accountKeyMismatch');
    return undefined;
  }

  #ensureAccount(): Promise<string> {
    this.#accountId ??= this.#upsertAccount().catch((error: unknown) => {
      this.#accountId = undefined;
      throw error;
    });
    return this.#accountId;
  }

  async #upsertAccount(): Promise<string> {
    const { accountKey, bankCode, iban, currency } = this.#account;
    await this.#db
      .insert(accounts)
      .values({ accountKey, bankCode, iban, currency, createdAt: new Date() })
      .onConflictDoNothing({ target: accounts.accountKey });
    const [row] = await this.#db.select().from(accounts).where(eq(accounts.accountKey, accountKey));
    requireValid(row && row.bankCode === bankCode && row.iban === iban && row.currency === currency, 'accountKeyMismatch');
    return row.id;
  }

  async #locked<R>(operation: (tx: Transaction, accountId: string, stage: Stage) => Promise<R>): Promise<R | StoreFailure> {
    const stage: Stage = { current: 'read' };
    try {
      const accountId = await this.#ensureAccount();
      return await this.#db.transaction(async (tx) => {
        const rows = (await tx.execute(
          sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker:' || account_key, 0)) as locked
            from accounts where id = ${accountId}`,
        )) as unknown as readonly { locked: unknown }[];
        if (rows[0]?.locked !== true) return { kind: 'busy' } as const;
        return operation(tx, accountId, stage);
      });
    } catch (error) {
      return failed(reasonFor(error, stage));
    }
  }

  async #hasUnfinishedRun(tx: Transaction, accountId: string): Promise<boolean> {
    const rows = await tx
      .select({ id: syncRuns.id })
      .from(syncRuns)
      .where(and(eq(syncRuns.accountId, accountId), isNull(syncRuns.finishedAt)))
      .limit(1);
    return rows.length > 0;
  }

  async #load(tx: Transaction, accountId: string): Promise<AccountState> {
    const [row] = await tx.select().from(syncState).where(eq(syncState.accountId, accountId));
    if (!row) return emptyState;
    let session: string | null = null;
    if (row.sessionCiphertext !== null) {
      const opened = await openSession(this.#key, row.sessionCiphertext);
      requireValid(isSession(opened), 'stateUnreadable');
      session = opened;
    }
    const { windowFrom, windowTo, through } = row;
    if (through === null) {
      requireValid(windowFrom === null && windowTo === null && session === null, 'stateUnreadable');
      return { authHalted: row.authHalted, session, committed: null };
    }
    requireValid(windowFrom !== null && windowTo !== null, 'stateUnreadable');
    const [snapshot] = await tx
      .select()
      .from(balanceSnapshots)
      .where(eq(balanceSnapshots.accountId, accountId))
      .orderBy(desc(balanceSnapshots.id))
      .limit(1);
    requireValid(snapshot && isCurrency(snapshot.currency), 'stateUnreadable');
    return {
      authHalted: row.authHalted,
      session,
      committed: {
        window: { from: windowFrom, to: windowTo },
        through,
        rows: await this.#loadRows(tx, accountId),
        balance: {
          amountMinor: snapshot.amountMinor.toString(),
          currency: snapshot.currency,
          observedAt: snapshot.observedAt.toISOString(),
        },
      },
    };
  }

  async #loadRows(tx: Transaction, accountId: string): Promise<BookingEvidence[]> {
    const stored = await tx
      .select({
        date: bookings.bookingDate,
        key: bookings.matchKey,
        text: bookings.textDigest,
        reference: bookings.referenceDigest,
      })
      .from(bookings)
      .where(eq(bookings.accountId, accountId))
      .orderBy(asc(bookings.bookingDate), asc(bookings.matchKey), asc(bookings.occurrence));
    const rows: { date: string; key: string; occurrences: BookingOccurrence[] }[] = [];
    for (const { date, key, text, reference } of stored) {
      let row = rows.at(-1);
      if (row?.key !== key) {
        requireValid(!rows.some((existing) => existing.key === key), 'stateUnreadable');
        row = { date, key, occurrences: [] };
        rows.push(row);
      }
      row.occurrences.push({ text, reference });
    }
    return rows;
  }

  async #startRun(accountId: string, window: DateRange): Promise<number> {
    const [run] = await this.#db
      .insert(syncRuns)
      .values({ accountId, startedAt: new Date(), windowFrom: window.from, windowTo: window.to })
      .returning({ id: syncRuns.id });
    requireValid(run, 'stateWriteFailed');
    return run.id;
  }

  async #finishRun(tx: Transaction, runId: number, result: string, added: number | null): Promise<void> {
    await tx.update(syncRuns).set({ finishedAt: new Date(), result, added }).where(eq(syncRuns.id, runId));
  }

  async #commit(tx: Transaction, accountId: string, runId: number | null, next: AccountState, delivery?: Delivery): Promise<void> {
    requireValid(isNextState(next), 'stateWriteFailed');
    const now = new Date();
    if (delivery !== undefined) {
      requireValid(runId !== null && next.committed !== null && isDelivery(delivery), 'stateWriteFailed');
      if (delivery.bookings.length > 0) {
        await tx
          .insert(bookings)
          .values(
            delivery.bookings.map((booking) => ({
              id: booking.id,
              accountId,
              bookingDate: booking.bookingDate,
              valueDate: booking.valueDate,
              amountMinor: booking.amountMinor,
              currency: booking.currency,
              entryStatus: booking.entryStatus as 'booked',
              description: booking.description ?? null,
              bankReference: booking.bankReference ?? null,
              matchKey: booking.matchKey,
              occurrence: booking.occurrence,
              textDigest: booking.textDigest,
              referenceDigest: booking.referenceDigest,
              firstSeenRun: runId,
              lastSeenRun: runId,
              firstSeenAt: now,
            })),
          )
          .onConflictDoUpdate({
            target: bookings.id,
            set: {
              description: sql`excluded.description`,
              bankReference: sql`excluded.bank_reference`,
              textDigest: sql`excluded.text_digest`,
              referenceDigest: sql`excluded.reference_digest`,
              lastSeenRun: sql`excluded.last_seen_run`,
            },
          });
      }
      const { amountMinor, currency, observedAt } = delivery.balance;
      await tx
        .insert(balanceSnapshots)
        .values({ accountId, kind: 'booked', amountMinor, currency, observedAt: new Date(observedAt), syncRunId: runId });
    }
    const state = {
      authHalted: next.authHalted,
      sessionCiphertext: next.session === null ? null : await sealSession(this.#key, next.session),
      windowFrom: next.committed?.window.from ?? null,
      windowTo: next.committed?.window.to ?? null,
      through: next.committed?.through ?? null,
      updatedAt: now,
    };
    await tx
      .insert(syncState)
      .values({ accountId, ...state })
      .onConflictDoUpdate({ target: syncState.accountId, set: state });
    if (runId !== null) await this.#finishRun(tx, runId, delivery ? 'complete' : 'stateUpdated', delivery ? delivery.added : null);
  }

  async withAccount<R>(
    accountKey: string,
    window: DateRange | null,
    op: (tx: AccountTransaction) => Promise<R>,
  ): Promise<R | AccountFailure> {
    const rejected = this.#precheck(accountKey) ?? (isWindow(window) ? undefined : failed('invalidWindow'));
    if (rejected) return rejected;
    return this.#locked<R | AccountFailure>(async (tx, accountId, stage) => {
      if (await this.#hasUnfinishedRun(tx, accountId)) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
      const state = await this.#load(tx, accountId);
      stage.current = 'write';
      const runId = window === null ? null : await this.#startRun(accountId, window);

      let active = true;
      let pending: Promise<void> | undefined;
      const commit = (next: AccountState, delivery?: Delivery): Promise<void> => {
        if (!active || pending) return Promise.reject(new ValidationError('stateWriteFailed'));
        pending = this.#commit(tx, accountId, runId, next, delivery).catch(() => {
          throw new ValidationError('stateWriteFailed');
        });
        void pending.catch(() => {});
        return pending;
      };
      let result: R;
      try {
        result = await op(Object.freeze({ state, commit }));
      } finally {
        active = false;
        await pending;
      }
      if (!pending && runId !== null) await this.#finishRun(tx, runId, 'noChange', null);
      return result;
    });
  }

  async recoverInterruptedRun(accountKey: string, acknowledgement: { readonly acknowledgeUnknownOutcome: true }): Promise<RecoveryResult> {
    if (!isAccountKey(accountKey)) return failed('invalidWindow');
    if (acknowledgement?.acknowledgeUnknownOutcome !== true) return failed('recoveryAcknowledgementRequired');
    const rejected = this.#precheck(accountKey);
    if (rejected) return rejected;
    return this.#locked<RecoveryResult>(async (tx, accountId, stage) => {
      stage.current = 'write';
      const now = new Date();
      const interrupted = await tx
        .update(syncRuns)
        .set({ finishedAt: now, result: 'interrupted', reason: 'interruptedRun' })
        .where(and(eq(syncRuns.accountId, accountId), isNull(syncRuns.finishedAt)))
        .returning({ id: syncRuns.id });
      if (interrupted.length === 0) return { kind: 'notNeeded' };
      await tx
        .insert(syncState)
        .values({ accountId, authHalted: true, updatedAt: now })
        .onConflictDoUpdate({ target: syncState.accountId, set: { authHalted: true, updatedAt: now } });
      return { kind: 'recovered' };
    });
  }

  async resetAuth(accountKey: string): Promise<{ readonly kind: 'reset' } | AccountFailure> {
    return this.withAccount<{ readonly kind: 'reset' }>(accountKey, null, async ({ state, commit }) => {
      if (state.authHalted) await commit({ ...state, authHalted: false, session: null });
      return { kind: 'reset' };
    });
  }
}
