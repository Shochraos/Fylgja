import type { AccessRole } from './item-access';

export type ShareKind = 'account' | 'depot' | 'manualAccount';

export type ShareRefusal =
  | 'notFound'
  | 'userNotFound'
  | 'alreadyShared'
  | 'ibanTracked'
  | 'holderAccess'
  | 'selfAction'
  | 'shareLimitReached'
  | 'invalidRequest';

export const maxSharesPerItem = 20;

const accountRoles: readonly AccessRole[] = ['owner', 'viewer'];
const viewerOnly: readonly AccessRole[] = ['viewer'];

export function grantableRoles(kind: ShareKind): readonly AccessRole[] {
  return kind === 'account' ? accountRoles : viewerOnly;
}

export function canGrant(kind: ShareKind, role: AccessRole): boolean {
  return grantableRoles(kind).includes(role);
}
