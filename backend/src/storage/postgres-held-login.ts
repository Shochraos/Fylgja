import { and, type Column, eq, type SQL } from 'drizzle-orm';
import { bankLogins } from './schema';

export function heldLoginOf(loginId: Column, userId: string): SQL | undefined {
  return and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId));
}
