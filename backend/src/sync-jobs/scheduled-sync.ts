import { webSignIn } from '../banking/web-sign-in';
import type { PostgresScheduledLogins, ScheduledLogin } from '../storage/postgres-scheduled-logins';
import type { LoginRunner } from './login-runner';
import { nextRunAt, type SyncTime } from './sync-time';
import { webSignInRuleFor } from './web-sign-in-rules';

export interface PassSummary {
  readonly started: number;
  readonly skipped: number;
}

export interface SyncTimer {
  set(callback: () => void, ms: number): () => void;
}

export interface ScheduledSyncDeps {
  readonly runner: Pick<LoginRunner, 'start' | 'finished'>;
  readonly logins: Pick<PostgresScheduledLogins, 'candidates'>;
  readonly time: SyncTime;
  readonly clock: () => Date;
  readonly timer: SyncTimer;
  readonly log: (line: string) => void;
}

export class ScheduledSync {
  readonly #deps: ScheduledSyncDeps;
  readonly #stopSignal: Promise<void>;
  #signalStop: () => void = () => {};
  #started = false;
  #stopped = false;
  #dueAt = 0;
  #cancel: (() => void) | undefined;
  #pass: Promise<PassSummary> | undefined;

  constructor(deps: ScheduledSyncDeps) {
    this.#deps = deps;
    this.#stopSignal = new Promise<void>((resolve) => {
      this.#signalStop = resolve;
    });
  }

  start(): void {
    if (this.#started || this.#stopped) return;
    this.#started = true;
    this.#arm();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#cancel?.();
    this.#cancel = undefined;
    this.#signalStop();
    await this.#pass?.catch(() => undefined);
  }

  runPass(): Promise<PassSummary> {
    if (this.#pass !== undefined) return this.#pass;
    const pass = this.#runPass();
    const clear = () => {
      if (this.#pass === pass) this.#pass = undefined;
    };
    this.#pass = pass;
    pass.then(clear, clear);
    return pass;
  }

  #arm(): void {
    if (this.#stopped) return;
    const now = this.#deps.clock().getTime();
    const due = nextRunAt(new Date(Math.max(now, this.#dueAt)), this.#deps.time).getTime();
    this.#dueAt = due;
    this.#cancel = this.#deps.timer.set(() => this.#fire(), due - now);
  }

  #fire(): void {
    this.#cancel = undefined;
    void this.runPass()
      .catch(() => undefined)
      .then(() => this.#arm());
  }

  async #runPass(): Promise<PassSummary> {
    const candidates = await this.#candidates();
    if (candidates === undefined) {
      this.#deps.log('Scheduled sync failed.');
      return { started: 0, skipped: 0 };
    }
    let started = 0;
    let skipped = 0;
    try {
      for (const login of candidates) {
        if (this.#stopped) break;
        if (this.#overdue(login) || this.#deps.runner.start(login.id, 'sync') === 'runInProgress') {
          skipped += 1;
          continue;
        }
        started += 1;
        await Promise.race([this.#deps.runner.finished(login.id) ?? Promise.resolve(), this.#stopSignal]);
      }
    } finally {
      this.#deps.log(`Scheduled sync: ${started} started, ${skipped} skipped.`);
    }
    return { started, skipped };
  }

  async #candidates(): Promise<readonly ScheduledLogin[] | undefined> {
    try {
      return await this.#deps.logins.candidates();
    } catch {
      return undefined;
    }
  }

  #overdue(login: ScheduledLogin): boolean {
    const rule = webSignInRuleFor(login.bankCode);
    return rule !== undefined && webSignIn(login.webSignInConfirmedAt, rule, this.#deps.clock()).status === 'overdue';
  }
}
