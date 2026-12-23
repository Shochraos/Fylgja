import { accountDay } from '../banking/fints/checks';
import { addDays } from '../dates/calendar-month';
import { pathDays } from '../forecast/balance-path';
import { maxSeriesDays } from '../forecast/balance-series';
import type { BalanceModel } from '../ml/balance-model';
import type { RunQueue } from '../ml/run-queue';
import type { PostgresBalanceForecasts } from '../storage/postgres-balance-forecasts';
import { balanceForecastOutcome } from './balance-forecast-outcome';
import { UserRuns } from './user-runs';

export const forecastNotSaved = 'Cash forecast: a run could not be saved.';

/** A whole series, up to the oldest last read day whose path still reaches past today. */
const daysRead = maxSeriesDays + pathDays;

export interface BalanceForecasterDeps {
  readonly store: Pick<PostgresBalanceForecasts, 'source' | 'store'>;
  readonly model: BalanceModel;
  /** Shared with everything else that starts Python. */
  readonly queue: RunQueue;
  /** Whether the model forecasts at all: while it does not, nothing runs. */
  readonly enabled: () => boolean;
  readonly clock: () => Date;
  readonly log: (line: string) => void;
}

/** Forecasts the cash of one user at a time with the model, from the read to the write. */
export class BalanceForecaster {
  readonly #deps: BalanceForecasterDeps;
  readonly #runs = new UserRuns();
  readonly #waiting = new Set<string>();

  constructor(deps: BalanceForecasterDeps) {
    this.#deps = deps;
  }

  /** Queues a run for every owner of the accounts that a sync has read. Nothing waits for them. */
  afterSync(userIds: readonly string[]): void {
    for (const userId of userIds) this.request(userId);
  }

  /** Queues a run for the user, unless one is still waiting, which will read the same. */
  request(userId: string): void {
    if (!this.#deps.enabled() || this.#waiting.has(userId)) return;
    this.#waiting.add(userId);
    void this.#runs.track(userId, () => this.#run(userId));
  }

  /** Whether a run of the user goes on or waits. */
  running(userId: string): boolean {
    return this.#runs.running(userId);
  }

  /** Whether the model did not answer in the user's last run, or the run could not be saved. */
  failed(userId: string): boolean {
    return this.#runs.failed(userId);
  }

  async #run(userId: string): Promise<'ended' | 'failed'> {
    try {
      const outcome = await this.#deps.queue.add((signal) => {
        this.#waiting.delete(userId);
        return this.#forecast(userId, signal);
      });
      return outcome === 'dropped' ? 'ended' : outcome;
    } catch {
      this.#deps.log(forecastNotSaved);
      return 'failed';
    }
  }

  async #forecast(userId: string, signal: AbortSignal): Promise<'ended' | 'failed'> {
    const { store, model, enabled, clock } = this.#deps;
    if (!enabled()) return 'ended';
    const today = accountDay(clock());
    const source = await store.source(userId, addDays(today, -daysRead));
    const outcome = await balanceForecastOutcome(source, model, today, signal);
    // Switched off while the model was thinking, its answer is not wanted and its silence no failure.
    if (signal.aborted || !enabled() || outcome === 'nothingToAsk') return 'ended';
    if (outcome === 'unavailable') return 'failed';
    // An account or a user that is gone by now is no failure: the store keeps nothing of them.
    await store.store(userId, outcome.accountIds, { ...outcome.forecast, madeAt: clock() });
    return 'ended';
  }
}
