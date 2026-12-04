import type { FinTSTransport } from 'lib-fints';
import type { MismatchDetail } from './checks';
import type { FailurePhase, FrameSummary, Mt535FrameSummary, StageSource } from './failure-stage';
import { createIngConnection } from './ing-connection';
import type { Diagnostics } from './ing-diagnostic-events';
import type { ReadAccount } from './types';

export type { AccountSummary } from './ing-account-match';
export { ingBankCode, ingCurrency, matchesSupportedAccount, summarizeAccount } from './ing-account-match';
export type { DiagnosticEvent, Diagnostics, HeaderSummary, ReferenceSummary, SegmentSummary } from './ing-diagnostic-events';
export { summarizeMessage } from './ing-diagnostic-events';
export { isValidIngSettings } from './ing-profile';
export type { FailurePhase, FrameSummary, MismatchDetail, Mt535FrameSummary, StageSource };

export interface IngProfile {
  readonly accountKey: string;
  readonly iban: string;
  readonly productId: string;
  readonly userId: string;
  readonly pin: string;
}

export function createIngReader(
  inputProfile: IngProfile,
  exchange: FinTSTransport,
  clock: () => Date = () => new Date(),
  diagnostics?: Diagnostics,
): ReadAccount {
  let profile: IngProfile;
  try {
    const { accountKey, iban, productId, userId, pin } = inputProfile;
    profile = { accountKey, iban, productId, userId, pin };
  } catch {
    return async () => ({ kind: 'failed', authRejected: false, reason: 'invalidProfile' });
  }
  const { accountKey, iban, productId, userId, pin } = profile;
  return (window, previousSession) =>
    createIngConnection({ productId, userId, pin, accounts: [{ accountKey, iban }] }, exchange, clock, diagnostics).readAccount(
      accountKey,
      window,
      previousSession,
    );
}
