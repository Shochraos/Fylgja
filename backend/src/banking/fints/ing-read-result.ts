import { haltsAuthentication } from './auth-halt-reasons';
import { failureDetail } from './checks';
import { failureSource, frameSummary, type StageSource } from './failure-stage';
import type { ExchangeFailure } from './ing-checked-exchange';
import type { DepotPhase } from './ing-depot-pages';
import { type Diagnostics, report } from './ing-diagnostic-events';
import type { ReadPhase } from './ing-statement-pages';
import type { FailureReason, ReadResult } from './types';

export type LoginFailure = Exclude<ReadResult, { kind: 'complete' } | { kind: 'incomplete' }>;
export type SetupPhase = 'synchronization' | 'discovery';
export type CallPhase = ReadPhase | DepotPhase;

export interface FailureTrace {
  readonly error: unknown;
  readonly reason: FailureReason;
  readonly phase: CallPhase;
  readonly setupPhase: SetupPhase;
  readonly exchangeFailure: ExchangeFailure | undefined;
  readonly thrownByLibrary: (error: unknown) => boolean;
}

export function loginScopedResult(reason: FailureReason): LoginFailure {
  if (reason === 'approvalRequired') return Object.freeze({ kind: 'actionRequired', reason });
  if (haltsAuthentication(reason)) return Object.freeze({ kind: 'failed', authRejected: true, reason });
  return Object.freeze({ kind: 'failed', authRejected: false, reason });
}

export function readResult(reason: FailureReason, phase: CallPhase): ReadResult {
  const result = loginScopedResult(reason);
  const ordered = phase === 'statement' || phase === 'depot';
  if (ordered && result.kind === 'failed' && !result.authRejected) return Object.freeze({ kind: 'incomplete', reason });
  return result;
}

export function haltsConnection(result: ReadResult): boolean {
  return result.kind === 'failed' && result.authRejected;
}

export function reportFailure(diagnostics: Diagnostics | undefined, trace: FailureTrace) {
  const { error, reason, phase, exchangeFailure } = trace;
  const detail = exchangeFailure ? exchangeFailure.detail : failureDetail(error);
  if (detail) report(diagnostics, () => Object.freeze({ kind: 'failure', reason, detail }));
  if (reason !== 'unexpectedError' && reason !== 'statementUnreadable') return;
  const stage = phase === 'setup' ? trace.setupPhase : phase;
  const traced: { source?: StageSource } = {};
  report(diagnostics, () => {
    const source = exchangeFailure ? exchangeFailure.origin : failureSource(error, trace.thrownByLibrary(error) ? 'library' : 'reader');
    traced.source = source;
    return Object.freeze({ kind: 'stage', phase: stage, source });
  });
  const frameKind = traced.source;
  if (frameKind === 'mt940Frame' || frameKind === 'mt942Frame') report(diagnostics, () => frameSummary(error, frameKind));
}
