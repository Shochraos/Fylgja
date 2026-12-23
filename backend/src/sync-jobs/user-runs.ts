/** Which users have a run that goes on or waits, and whose last one failed. It is known only until the server stops. */
export class UserRuns {
  readonly #counts = new Map<string, number>();
  readonly #failed = new Set<string>();

  running(userId: string): boolean {
    return this.#counts.has(userId);
  }

  failed(userId: string): boolean {
    return this.#failed.has(userId);
  }

  /** Counts the run from now until it ends. It says itself how it ended and does not throw. */
  async track(userId: string, run: () => Promise<'ended' | 'failed'>): Promise<void> {
    this.#counts.set(userId, (this.#counts.get(userId) ?? 0) + 1);
    try {
      if ((await run()) === 'failed') this.#failed.add(userId);
      else this.#failed.delete(userId);
    } finally {
      const left = (this.#counts.get(userId) ?? 1) - 1;
      if (left === 0) this.#counts.delete(userId);
      else this.#counts.set(userId, left);
    }
  }
}
