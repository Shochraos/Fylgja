import { type Column, eq, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { SharePerson } from './postgres-user-lookup';
import { users } from './schema';

interface SharerFields {
  readonly sharerUsername: string | null;
  readonly sharerDisplayName: string | null;
}

export type WithSharedBy<T extends SharerFields> = Omit<T, keyof SharerFields> & { readonly sharedBy: SharePerson | null };

export const sharer = alias(users, 'sharer');

export const sharerColumns = { sharerUsername: sharer.username, sharerDisplayName: sharer.displayName };

export function sharerOf(grantedBy: Column): SQL {
  return eq(sharer.id, grantedBy);
}

export function withSharedBy<T extends SharerFields>({ sharerUsername, sharerDisplayName, ...row }: T): WithSharedBy<T> {
  const sharedBy =
    sharerUsername === null || sharerDisplayName === null ? null : { username: sharerUsername, displayName: sharerDisplayName };
  return { ...row, sharedBy };
}
