import { waitAtMost } from '../ml/bounded-wait';
import type { CategoryModel } from '../ml/category-model';
import type { RunQueue } from '../ml/run-queue';
import type { PostgresSortingReads, SortingScope } from '../storage/postgres-sorting-reads';
import type { PostgresSortingWrites } from '../storage/postgres-sorting-writes';
import { sortingOutcome } from './sorting-outcome';

export const runNotSaved = 'Automatic categories: a run could not be saved.';

const syncWaitMs = 15_000;

export interface CategorySorterDeps {
  readonly reads: Pick<PostgresSortingReads, 'input'>;
  readonly writes: Pick<PostgresSortingWrites, 'store'>;
  readonly model: CategoryModel;
  readonly queue: RunQueue;
  readonly clock: () => Date;
  readonly log: (line: string) => void;
  readonly waitMs?: number;
}

/**
 * Sorts the bookings of one user at a time, from the read to the write. Which users have a run and whose last one failed is
 * known only until the server stops.
 */
export class CategorySorter {
  readonly #deps: CategorySorterDeps;
  readonly #runs = new Map<string, number>();
  readonly #waitingForOlder = new Set<string>();
  readonly #failed = new Set<string>();

  constructor(deps: CategorySorterDeps) {
    this.#deps = deps;
  }

  /** Queues one run per user and waits for them, but not so long that a slow one holds up the bank login. */
  async afterSync(userIds: readonly string[], loginId: string, afterRun: number | null): Promise<void> {
    const runs = userIds.map((userId) => this.#run(userId, { kind: 'sync', loginId, afterRun }));
    await waitAtMost(Promise.all(runs), this.#deps.waitMs ?? syncWaitMs);
  }

  /** Queues a run for the user's older bookings, unless one is still waiting. */
  sortOlder(userId: string): void {
    if (this.#waitingForOlder.has(userId)) return;
    this.#waitingForOlder.add(userId);
    void this.#run(userId, { kind: 'older' });
  }

  /** Whether a run of the user goes on or waits. */
  running(userId: string): boolean {
    return this.#runs.has(userId);
  }

  /** Whether the user's last run could not be saved. */
  failed(userId: string): boolean {
    return this.#failed.has(userId);
  }

  /** Drops the waiting runs and ends the one in progress, which stores nothing unless its write has begun. */
  stop(timeoutMs: number): Promise<void> {
    return this.#deps.queue.stop(timeoutMs);
  }

  async #run(userId: string, scope: SortingScope): Promise<void> {
    this.#runs.set(userId, (this.#runs.get(userId) ?? 0) + 1);
    try {
      await this.#deps.queue.add((signal) => {
        if (scope.kind === 'older') this.#waitingForOlder.delete(userId);
        return this.#sort(userId, scope, signal);
      });
      this.#failed.delete(userId);
    } catch {
      this.#failed.add(userId);
      this.#deps.log(runNotSaved);
    } finally {
      const left = (this.#runs.get(userId) ?? 1) - 1;
      if (left === 0) this.#runs.delete(userId);
      else this.#runs.set(userId, left);
    }
  }

  async #sort(userId: string, scope: SortingScope, signal: AbortSignal): Promise<void> {
    const { reads, writes, model, clock } = this.#deps;
    const input = await reads.input(userId, scope);
    if (!input.enabled && scope.kind === 'sync') return;
    const outcome = await sortingOutcome(input, model, signal);
    if (signal.aborted) return;
    await writes.store(userId, scope, outcome.decisions, outcome.model, clock());
  }
}
