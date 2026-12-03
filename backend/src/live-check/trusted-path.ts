import type { Stats } from 'node:fs';

export function isTrustedAncestor(info: Stats, owner: number): boolean {
  const trustedOwner = info.uid === owner || info.uid === 0;
  const safePermissions = (info.mode & 0o022) === 0 || (info.mode & 0o1000) !== 0;
  return info.isDirectory() && trustedOwner && safePermissions;
}
