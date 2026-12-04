import type { DepotOutcome } from '../banking/depot-sync';
import { depotSaveHints, hintFor } from './reason-hints';

export type FailureReport = (result: { readonly kind: string; readonly reason?: string }, prefix: string) => void;

export const savedLine = 'Saved to the database.';
const saveFailed = 'Saving that depot failed. Nothing was saved for it.';

export function reportDepots(outcomes: readonly DepotOutcome[], out: (line: string) => void, failure: FailureReport): number {
  let saved = 0;
  for (const { depotKey, result } of outcomes) {
    const prefix = `${depotKey}: `;
    if (result.kind === 'saved') {
      saved += 1;
      out(`${prefix}complete: ${result.statement.holdings.length} holdings on ${result.statement.statementDate}.`);
    } else if (result.kind === 'notRead') out(`${prefix}not read`);
    else if (result.kind === 'deliveryFailed') {
      out(`${prefix}deliveryFailed (${result.reason})`);
      out(saveFailed);
      const hint = hintFor(depotSaveHints, result.reason);
      if (hint !== undefined) out(hint);
    } else if (result.kind === 'failed' && result.authRejected) failure({ kind: 'authHalted', reason: result.reason }, prefix);
    else failure(result, prefix);
  }
  if (saved > 0) out(savedLine);
  return saved === outcomes.length ? 0 : 1;
}
