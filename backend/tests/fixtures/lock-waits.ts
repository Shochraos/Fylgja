import { expect } from 'bun:test';
import type { SQL } from 'bun';

function lockedBy(query: string): string {
  if (query.includes('pg_advisory_xact_lock')) return 'tracking lock';
  const verb = /^\s*(select|insert|update|delete)/i.exec(query)?.[1]?.toLowerCase() ?? 'statement';
  const table = /(?:from|into|update)\s+"?([a-z_]+)"?/i.exec(query)?.[1] ?? 'unknown';
  const mode = / for (no key update|key share|update|share)(?: of "[a-z_]+")?\s*$/i.exec(query.trim())?.[1];
  return `${verb} ${table}${mode === undefined ? '' : ` for ${mode}`}`;
}

export async function lockWaits(sql: SQL): Promise<string[]> {
  const rows: { event: string; query: string; behind: string }[] = await sql`
    select waiting.wait_event as event, waiting.query,
      case when exists (
        select 1 from pg_stat_activity blocker
        where blocker.pid = any(pg_blocking_pids(waiting.pid)) and blocker.wait_event_type = 'Lock'
      ) then 'a waiter' else 'the holder' end as behind
    from pg_stat_activity waiting
    where waiting.datname = current_database() and waiting.wait_event_type = 'Lock'`;
  return rows.map(({ event, query, behind }) => `${lockedBy(query)} (${event}) behind ${behind}`).sort();
}

export function waitsOn(sql: SQL, expected: readonly string[]): () => Promise<void> {
  return async () => {
    expect(await lockWaits(sql)).toEqual([...expected].sort());
  };
}
