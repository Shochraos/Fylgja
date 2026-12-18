import type { DepotSyncResult } from '../banking/depot-sync';
import type { DiagnosticEvent, Diagnostics } from '../banking/fints/ing-reader';
import type { LoginListResult } from '../banking/login-listing';
import type { LoginSyncResult } from '../banking/login-sync';
import { runTrace } from './run-trace';

type TracedResult = LoginSyncResult | DepotSyncResult | LoginListResult<unknown>;

function resultReasons(result: TracedResult): readonly string[] {
  if (result.kind === 'synced') {
    const outcomes = 'accounts' in result ? result.accounts : result.depots;
    return outcomes.flatMap((outcome) => ('reason' in outcome.result ? [outcome.result.reason] : []));
  }
  return 'reason' in result && result.reason !== undefined ? [result.reason] : [];
}

export class RunTraceRecorder {
  readonly #events: DiagnosticEvent[] = [];
  readonly #reasons: string[] = [];
  #connected = false;

  diagnostics(): Diagnostics {
    this.#connected = true;
    return (event) => {
      this.#events.push(event);
    };
  }

  note(result: TracedResult): void {
    this.#reasons.push(...resultReasons(result));
  }

  lines(summaryReason: string | null): readonly string[] {
    if (!this.#connected) return [];
    return runTrace(this.#events, summaryReason === null ? this.#reasons : [...this.#reasons, summaryReason]);
  }
}
