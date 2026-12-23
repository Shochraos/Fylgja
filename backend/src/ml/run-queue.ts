import { waitAtMost } from './bounded-wait';

/** Runs work one after another for the whole server, because each piece may start Python. */
export class RunQueue {
  readonly #stop = new AbortController();
  #last: Promise<unknown> = Promise.resolve();

  /** Work in progress gets the signal when the queue stops. Work that has not started by then is dropped. */
  add<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T | 'dropped'> {
    const { signal } = this.#stop;
    const run = this.#last.then(async (): Promise<T | 'dropped'> => (signal.aborted ? 'dropped' : work(signal)));
    this.#last = run.catch(() => undefined);
    return run;
  }

  /** Drops the waiting work and ends the one in progress, for which it waits at most this long. */
  stop(timeoutMs: number): Promise<void> {
    this.#stop.abort();
    return waitAtMost(this.#last, timeoutMs);
  }
}
