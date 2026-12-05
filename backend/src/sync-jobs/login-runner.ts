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
  readonly #running = new Map<string, RunningJob>();

  constructor(job: (loginId: string, kind: RunKind) => Promise<unknown>, clock: () => Date) {
    this.#job = job;
    this.#clock = clock;
  }

  start(loginId: string, kind: RunKind): StartResult {
    if (this.#running.has(loginId)) return 'runInProgress';
    const startedAt = this.#clock();
    const done = Promise.resolve()
      .then(() => this.#job(loginId, kind))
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

  running(loginId: string): RunningRun | undefined {
    const job = this.#running.get(loginId);
    return job === undefined ? undefined : { kind: job.kind, startedAt: new Date(job.startedAt.getTime()) };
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
