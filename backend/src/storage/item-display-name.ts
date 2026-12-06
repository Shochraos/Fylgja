import { type SQL, sql } from 'drizzle-orm';
import { accounts, depots } from './schema';

export function accountDisplayName(): SQL<string> {
  return sql<string>`coalesce(${accounts.displayName}, ${accounts.accountKey})`;
}

export function depotDisplayName(): SQL<string> {
  return sql<string>`coalesce(${depots.displayName}, ${depots.depotKey})`;
}
