import { z } from 'zod';
import { grantableRoles, type ShareKind } from '../access/share-rules';
import { sharedBy } from './read-schemas';
import { lookupUsername } from './user-lookup-schemas';

function shareRole(kind: ShareKind) {
  return z.enum(grantableRoles(kind));
}

export function shareBody(kind: ShareKind) {
  return z.strictObject({ username: lookupUsername, role: shareRole(kind) });
}

export function shareChangeBody(kind: ShareKind) {
  return z.strictObject({ role: shareRole(kind) });
}

export const shareParam = z.object({ id: z.guid(), userId: z.guid() });

export const shareResponse = z.object({
  userId: z.string(),
  username: z.string(),
  displayName: z.string(),
  role: z.enum(['owner', 'viewer']),
  holder: z.boolean(),
  sharedBy,
  grantedAt: z.iso.datetime(),
});

export const sharesResponse = z.object({ shares: z.array(shareResponse) });
