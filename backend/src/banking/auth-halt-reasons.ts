import type { FailureReason } from './fints/types';

export type AuthHaltReason = Extract<FailureReason, 'loginRejected' | 'initializationRefused' | 'loginReplyUnreadable'>;

export const authHaltReasons: ReadonlySet<FailureReason> = new Set<AuthHaltReason>([
  'loginRejected',
  'initializationRefused',
  'loginReplyUnreadable',
]);

export function haltsAuthentication(reason: FailureReason): reason is AuthHaltReason {
  return authHaltReasons.has(reason);
}
