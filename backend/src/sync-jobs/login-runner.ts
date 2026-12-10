import type { RunKind } from '../banking/run-kind';

export type StartResult = 'started' | 'runInProgress';

export interface RunningRun {
  readonly kind: RunKind;
  readonly startedAt: Date;
}

interface RunningJob extends RunningRun {
  readonly done: Promise<void>;
}

export class LoginRunner {
  readonly #job: (loginId: string, kind: RunKind) => Promise<unknown>;
  readonly #clock: () => Date;
  readonly #capacity: number;
  readonly #running = new Map<string, RunningJob>();
  readonly #reserved = new Set<string>();
  readonly #waiting: ((mayRun: boolean) => void)[] = [];
  #active = 0;
  #stopped = false;

  constructor(job: (loginId: string, kind: RunKind) => Promise<unknown>, clock: () => Date, capacity: number) {
    this.#job = job;
    this.#clock = clock;
    this.#capacity = capacity;
  }

  #turn(): Promise<boolean> {
    if (this.#stopped) return Promise.resolve(false);
    if (this.#active < this.#capacity) {
      this.#active += 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  async #inTurn(loginId: string, kind: RunKind): Promise<void> {
    if (!(await this.#turn())) return;
    try {
      if (!this.#stopped) await this.#job(loginId, kind);
    } finally {
      const next = this.#waiting.shift();
      if (next === undefined) this.#active -= 1;
      else next(true);
    }
  }

  #busy(loginId: string): boolean {
    return this.#running.has(loginId) || this.#reserved.has(loginId);
  }

  start(loginId: string, kind: RunKind): StartResult {
    if (this.#busy(loginId)) return 'runInProgress';
    const startedAt = this.#clock();
    const done = Promise.resolve()
      .then(() => this.#inTurn(loginId, kind))
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.#running.delete(loginId);
      });
    this.#running.set(loginId, { kind, startedAt, done });
    return 'started';
  }

  exclusive<T>(loginId: string, work: () => Promise<T>): Promise<T | 'runInProgress'> {
    return this.exclusiveAll([loginId], work);
  }

  async exclusiveAll<T>(loginIds: readonly string[], work: () => Promise<T>): Promise<T | 'runInProgress'> {
    const reserved = [...new Set(loginIds)];
    if (reserved.some((loginId) => this.#busy(loginId))) return 'runInProgress';
    for (const loginId of reserved) this.#reserved.add(loginId);
    try {
      return await work();
    } finally {
      for (const loginId of reserved) this.#reserved.delete(loginId);
    }
  }

  finished(loginId: string): Promise<void> | undefined {
    return this.#running.get(loginId)?.done;
  }

  running(loginId: string): RunningRun | undefined {
    const job = this.#running.get(loginId);
    return job === undefined ? undefined : { kind: job.kind, startedAt: new Date(job.startedAt.getTime()) };
  }

  stop(timeoutMs: number): Promise<void> {
    this.#stopped = true;
    for (const waiting of this.#waiting.splice(0)) waiting(false);
    return this.settle(timeoutMs);
  }

  async settle(timeoutMs: number): Promise<void> {
    const jobs = [...this.#running.values()].map((job) => job.done);
    if (jobs.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    try {
      await Promise.race([Promise.all(jobs).then(() => undefined), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
