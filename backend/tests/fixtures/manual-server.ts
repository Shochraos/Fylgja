import type { SQL } from 'bun';
import { type ApiServer, apiServerStart } from './api-server';
import { sharedServer } from './shared-server';

export function manualServer(): () => ApiServer {
  let tick = 0;
  return sharedServer({
    clock: () => {
      tick += 1;
      return new Date(apiServerStart.getTime() + tick);
    },
  });
}

export async function userIdOf(sql: SQL, username: string): Promise<string> {
  const [row]: { id: string }[] = await sql`select id from users where username = ${username}`;
  if (row === undefined) throw new Error('no user');
  return row.id;
}

export async function entryCount(sql: SQL, accountIds: readonly string[]): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from manual_entries where account_id in ${sql(accountIds)}`;
  return row?.n ?? -1;
}
