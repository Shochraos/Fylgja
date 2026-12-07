import type { ManualAccountKind } from './manual-account-kind';

export function reportedPaidIn(kind: ManualAccountKind, paidInMinor: bigint | null): bigint | null {
  return kind === 'securities' ? paidInMinor : null;
}
