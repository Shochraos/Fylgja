import { webSignIn } from '../banking/web-sign-in';
import type { PostgresScheduledLogins, ScheduledLogin } from '../storage/postgres-scheduled-logins';
import type { LoginRunner } from './login-runner';
import { nextRunAt, type SyncTime } from './sync-time';
import { webSignInRuleFor } from './web-sign-in-rules';

export interface WorkerSummary {
  readonly started: number;
  readonly skipped: number;
}

export interface SyncTimer {
  set(callback: () => void, ms: number): () => void;
}

export interface ScheduledSyncDeps {
  readonly runner: Pick<LoginRunner, 'start' | 'finished'>;
  readonly logins: Pick<PostgresScheduledLogins, 'candidates'>;
  readonly clock: () => Date;
  readonly timer: SyncTimer;
  readonly log: (line: string) => void;
}

interface Due {
  readonly syncTime: SyncTime;
  readonly at: number;
}

const minuteMs = 60_000;
const catchUpMs = 86_400_000;
const idle: WorkerSummary = Object.freeze({ started: 0, skipped: 0 });

function sameTime(a: SyncTime, b: SyncTime): boolean {
  return a.hour === b.hour && a.minute === b.minute;
}

export class ScheduledSync {
  readonly #deps: ScheduledSyncDeps;
  readonly #stopSignal: Promise<void>;
  readonly #queue = new Map<string, Due>();
  #signalStop: () => void = () => {};
  #started = false;
  #stopped = false;
  #failing = false;
  #lastGood: number;
  #cancel: (() => void) | undefined;
  #ticks: Promise<void> = Promise.resolve();
  #working = false;
  #worker: Promise<WorkerSummary> = Promise.resolve(idle);
  #drain: Promise<WorkerSummary> = Promise.resolve(idle);

  constructor(deps: ScheduledSyncDeps) {
    this.#deps = deps;
    this.#lastGood = deps.clock().getTime();
    this.#stopSignal = new Promise<void>((resolve) => {
      this.#signalStop = resolve;
    });
  }

  start(): void {
    if (this.#started || this.#stopped) return;
    this.#started = true;
    this.#lastGood = this.#deps.clock().getTime();
    this.#arm();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#cancel?.();
    this.#cancel = undefined;
    this.#signalStop();
    await this.#ticks;
    await this.#worker;
  }

  tick(): Promise<void> {
    const now = this.#deps.clock().getTime();
    return this.#serial(() => this.#tick(now));
  }

  drained(): Promise<WorkerSummary> {
    return this.#drain;
  }

  #arm(): void {
    if (this.#stopped) return;
    const now = this.#deps.clock().getTime();
    this.#cancel = this.#deps.timer.set(() => this.#fire(), minuteMs - (now % minuteMs));
  }

  #fire(): void {
    this.#cancel = undefined;
    void this.tick()
      .catch(() => undefined)
      .then(() => this.#arm());
  }

  async #tick(now: number): Promise<void> {
    if (this.#stopped) return;
    const candidates = await this.#read();
    if (this.#stopped) return;
    if (candidates === undefined) {
      this.#reportFailure();
      return;
    }
    const from = new Date(Math.max(this.#lastGood, now - catchUpMs));
    for (const { id, syncTime } of candidates) {
      const at = nextRunAt(from, syncTime).getTime();
      if (at <= now) this.#queue.set(id, { syncTime, at });
    }
    this.#lastGood = Math.max(this.#lastGood, now);
    this.#startWorker();
  }

  #startWorker(): void {
    if (this.#working) return;
    if (this.#queue.size === 0) {
      this.#drain = Promise.resolve(idle);
      return;
    }
    this.#working = true;
    this.#worker = this.#work();
    this.#drain = this.#worker;
  }

  async #work(): Promise<WorkerSummary> {
    let started = 0;
    let skipped = 0;
    let handled = 0;
    let unreadable = false;
    try {
      while (this.#queue.size > 0 && !this.#stopped) {
        const next = await this.#serial(() => this.#next());
        if (this.#stopped || next === 'empty') break;
        if (next === 'unreadable') {
          unreadable = true;
          break;
        }
        handled += 1;
        const login = next.login;
        if (login === undefined) continue;
        if (this.#overdue(login) || this.#deps.runner.start(login.id, 'sync') === 'runInProgress') {
          skipped += 1;
          continue;
        }
        started += 1;
        const job = this.#deps.runner.finished(login.id);
        if (job !== undefined) await Promise.race([job, this.#stopSignal]);
      }
    } catch {
    } finally {
      this.#working = false;
      if (handled > 0) this.#deps.log(`Scheduled sync: ${started} started, ${skipped} skipped.`);
      if (unreadable) this.#reportFailure();
    }
    return { started, skipped };
  }

  #serial<T>(step: () => Promise<T>): Promise<T> {
    const result = this.#ticks.then(step);
    this.#ticks = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #next(): Promise<{ readonly login: ScheduledLogin | undefined } | 'unreadable' | 'empty'> {
    // A step queued behind a tick may run after stop(); it reads nothing then.
    if (this.#stopped) return 'empty';
    const eligible = await this.#read();
    if (eligible === undefined) return 'unreadable';
    const first = this.#queue.entries().next();
    if (first.done === true) return 'empty';
    const [id, due] = first.value;
    this.#queue.delete(id);
    const login = eligible.find((candidate) => candidate.id === id);
    return { login: login !== undefined && this.#stillDue(login.syncTime, due) ? login : undefined };
  }

  #stillDue(current: SyncTime, due: Due): boolean {
    return sameTime(current, due.syncTime) || nextRunAt(new Date(due.at), current).getTime() <= this.#lastGood;
  }

  async #read(): Promise<readonly ScheduledLogin[] | undefined> {
    try {
      const candidates = await this.#deps.logins.candidates();
      this.#failing = false;
      return candidates;
    } catch {
      return undefined;
    }
  }

  #reportFailure(): void {
    if (!this.#failing) this.#deps.log('Scheduled sync failed.');
    this.#failing = true;
  }

  #overdue(login: ScheduledLogin): boolean {
    const rule = webSignInRuleFor(login.bankCode);
    return rule !== undefined && webSignIn(login.webSignInConfirmedAt, rule, this.#deps.clock()).status === 'overdue';
  }
}
