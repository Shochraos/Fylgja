import { webSignIn } from '../banking/web-sign-in';
import type { SyncSettings } from '../config/app-config';
import type { PostgresScheduledLogins, ScheduledLogin } from '../storage/postgres-scheduled-logins';
import type { LoginRunner } from './login-runner';
import { nextRunAt } from './sync-time';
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
  readonly sync: SyncSettings;
  readonly clock: () => Date;
  readonly timer: SyncTimer;
  readonly log: (line: string) => void;
}

export class ScheduledSync {
  readonly #deps: ScheduledSyncDeps;
  readonly #stopSignal: Promise<void>;
  #signalStop: () => void = () => {};
  #sync: SyncSettings;
  #generation = 0;
  #started = false;
  #stopped = false;
  #dueAt = 0;
  #cancel: (() => void) | undefined;
  #pass: Promise<PassSummary> | undefined;

  constructor(deps: ScheduledSyncDeps) {
    this.#deps = deps;
    this.#sync = deps.sync;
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

  apply(sync: SyncSettings): void {
    this.#sync = sync;
    this.#generation += 1;
    this.#cancel?.();
    this.#cancel = undefined;
    if (!this.#started) return;
    this.#dueAt = this.#deps.clock().getTime();
    this.#arm();
  }

  #arm(): void {
    if (this.#stopped || !this.#sync.enabled) return;
    const now = this.#deps.clock().getTime();
    const due = nextRunAt(new Date(Math.max(now, this.#dueAt)), this.#sync.time).getTime();
    const generation = this.#generation;
    this.#dueAt = due;
    this.#cancel = this.#deps.timer.set(() => this.#fire(generation), due - now);
  }

  #fire(generation: number): void {
    this.#cancel = undefined;
    void this.runPass()
      .catch(() => undefined)
      .then(() => {
        if (generation === this.#generation) this.#arm();
      });
  }

  async #runPass(): Promise<PassSummary> {
    const candidates = await this.#candidates();
    if (candidates === undefined) {
      this.#deps.log('Scheduled sync failed.');
      return { started: 0, skipped: 0 };
    }
    const wasEnabled = this.#sync.enabled;
    let eligible: readonly ScheduledLogin[] | undefined = candidates;
    let started = 0;
    let skipped = 0;
    let unreadable = false;
    try {
      for (const { id } of candidates) {
        if (this.#stopped || (wasEnabled && !this.#sync.enabled)) break;
        eligible ??= await this.#candidates();
        if (eligible === undefined) {
          unreadable = true;
          break;
        }
        const login = eligible.find((candidate) => candidate.id === id);
        if (login === undefined) continue;
        if (this.#overdue(login) || this.#deps.runner.start(id, 'sync') === 'runInProgress') {
          skipped += 1;
          continue;
        }
        started += 1;
        const job = this.#deps.runner.finished(id);
        if (job === undefined) continue;
        await Promise.race([job, this.#stopSignal]);
        eligible = undefined;
      }
    } finally {
      this.#deps.log(`Scheduled sync: ${started} started, ${skipped} skipped.`);
    }
    if (unreadable) this.#deps.log('Scheduled sync failed.');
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
