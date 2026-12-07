import type { ShareRecord } from '../storage/postgres-shares';

export function shareJson({ userId, username, displayName, role, holder, sharedBy, grantedAt }: ShareRecord) {
  return { userId, username, displayName, role, holder, sharedBy, grantedAt: grantedAt.toISOString() };
}
