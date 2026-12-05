import type { RunKind } from '../storage/postgres-login-runs';

export type StartResult = 'started' | 'runInProgress';

interface RunningJob {
  readonly kind: RunKind;
  readonly done: Promise<void>;
}

export class LoginRunner {
  readonly #job: (loginId: string, kind: RunKind) => Promise<unknown>;
  readonly #running = new Map<string, RunningJob>();

  constructor(job: (loginId: string, kind: RunKind) => Promise<unknown>) {
    this.#job = job;
  }

  start(loginId: string, kind: RunKind): StartResult {
    if (this.#running.has(loginId)) return 'runInProgress';
    const done = Promise.resolve()
      .then(() => this.#job(loginId, kind))
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.#running.delete(loginId);
      });
    this.#running.set(loginId, { kind, done });
    return 'started';
  }

  running(loginId: string): RunKind | undefined {
    return this.#running.get(loginId)?.kind;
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
