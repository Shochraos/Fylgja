import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { ListedEntry } from '../../src/banking/listed-entry';
import type { RunSummary } from '../../src/banking/run-summary';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresLoginRuns } from '../../src/storage/postgres-login-runs';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const bankCode = '50010517';
const startedAt = new Date('2026-02-01T10:00:00.000Z');
const finishedAt = new Date('2026-02-01T10:01:00.000Z');
const laterAt = new Date('2026-02-02T10:00:00.000Z');
const complete: RunSummary = { result: 'complete', reason: null, approvalRequested: false };
const partial: RunSummary = { result: 'partial', reason: 'windowSkipsCheckpoint', approvalRequested: false };
const approval: RunSummary = { result: 'actionRequired', reason: 'approvalRequired', approvalRequested: true };
const failed: RunSummary = { result: 'failed', reason: 'unexpectedError', approvalRequested: false };

function entry(overrides: Partial<ListedEntry<unknown>>): ListedEntry<unknown> {
  return {
    labels: {},
    entryKind: 'account',
    iban: 'DE57500105170000000042',
    depotNumber: null,
    currency: 'EUR',
    bankKind: 'checking',
    supported: true,
    ...overrides,
  };
}

interface Context {
  readonly db: Database;
  readonly sql: SQL;
  readonly runs: PostgresLoginRuns;
  readonly loginId: string;
}

async function withRuns(run: (context: Context) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, async (sql) => {
        const loginId = crypto.randomUUID();
        await sql`insert into bank_logins (id, login_key, bank_code, updated_at) values (${loginId}, ${loginId}, ${bankCode}, now())`;
        await run({ db, sql, runs: new PostgresLoginRuns(db), loginId });
      });
    } finally {
      await closeDatabase(db);
    }
  });
}

async function lastRun(sql: SQL, loginId: string) {
  const [row]: {
    last_run_kind: string | null;
    last_run_started_at: Date | null;
    last_run_finished_at: Date | null;
    last_run_result: string | null;
    last_run_reason: string | null;
    approval_needed_at: Date | null;
  }[] = await sql`
    select last_run_kind, last_run_started_at, last_run_finished_at, last_run_result, last_run_reason, approval_needed_at
    from bank_logins where id = ${loginId}`;
  return row;
}

async function listing(sql: SQL, loginId: string) {
  return sql`
    select position, entry_kind, iban, depot_number, currency, bank_kind, supported, listed_at
    from bank_login_listing where login_id = ${loginId} order by position`;
}

describe.skipIf(!databaseAvailable)('PostgresLoginRuns', () => {
  test('start records the kind and time and clears the previous result', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      await runs.start(loginId, 'sync', startedAt);
      await runs.finish(loginId, failed, finishedAt);
      await runs.start(loginId, 'listing', laterAt);
      expect(await lastRun(sql, loginId)).toEqual({
        last_run_kind: 'listing',
        last_run_started_at: laterAt,
        last_run_finished_at: null,
        last_run_result: null,
        last_run_reason: null,
        approval_needed_at: null,
      });
    });
  });

  test('finish records the result, reason and time', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      await runs.start(loginId, 'sync', startedAt);
      await runs.finish(loginId, partial, finishedAt);
      expect(await lastRun(sql, loginId)).toEqual({
        last_run_kind: 'sync',
        last_run_started_at: startedAt,
        last_run_finished_at: finishedAt,
        last_run_result: 'partial',
        last_run_reason: 'windowSkipsCheckpoint',
        approval_needed_at: null,
      });
    });
  });

  test('an approval request sets approval_needed_at once and keeps the first time', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      await runs.start(loginId, 'sync', startedAt);
      await runs.finish(loginId, approval, finishedAt);
      expect((await lastRun(sql, loginId))?.approval_needed_at).toEqual(finishedAt);
      await runs.start(loginId, 'sync', laterAt);
      await runs.finish(loginId, approval, laterAt);
      expect((await lastRun(sql, loginId))?.approval_needed_at).toEqual(finishedAt);
    });
  });

  test('a failed run keeps approval_needed_at and a complete or partial run clears it', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      for (const clearing of [complete, partial]) {
        await runs.finish(loginId, approval, finishedAt);
        await runs.finish(loginId, failed, laterAt);
        expect((await lastRun(sql, loginId))?.approval_needed_at).toEqual(finishedAt);
        await runs.finish(loginId, clearing, laterAt);
        expect((await lastRun(sql, loginId))?.approval_needed_at).toBeNull();
      }
    });
  });

  test('recordDepot writes the depot result, reason and time', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      await sql`insert into depots (depot_key, bank_code, depot_number, login_id, created_at)
        values ('runs-depot', ${bankCode}, '0000000045', ${loginId}, now()), ('other-depot', ${bankCode}, '0000000046', ${loginId}, now())`;
      await runs.recordDepot(loginId, 'runs-depot', 'failed', 'depotInvalid', finishedAt);
      await runs.recordDepot(loginId, 'runs-depot', 'saved', null, laterAt);
      expect(await sql`select depot_key, last_run_at, last_result, last_reason from depots order by depot_key`).toEqual([
        { depot_key: 'other-depot', last_run_at: null, last_result: null, last_reason: null },
        { depot_key: 'runs-depot', last_run_at: laterAt, last_result: 'saved', last_reason: null },
      ]);
    });
  });

  test('recordDepot leaves a depot of another login untouched', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      const otherId = crypto.randomUUID();
      await sql`insert into bank_logins (id, login_key, bank_code, updated_at) values (${otherId}, ${otherId}, ${bankCode}, now())`;
      await sql`insert into depots (depot_key, bank_code, depot_number, login_id, created_at)
        values ('foreign-depot', ${bankCode}, '0000000045', ${otherId}, now())`;
      await runs.recordDepot(loginId, 'foreign-depot', 'saved', null, laterAt);
      expect(await sql`select last_run_at, last_result, last_reason from depots`).toEqual([
        { last_run_at: null, last_result: null, last_reason: null },
      ]);
    });
  });

  test('replaceListing replaces the previous listing and skips account entries without IBAN', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      await runs.replaceListing(loginId, [entry({ iban: 'DE30500105170000000043' })], startedAt);
      await runs.replaceListing(
        loginId,
        [
          entry({}),
          entry({ iban: null, bankKind: null, supported: false }),
          entry({ entryKind: 'depot', iban: null, depotNumber: '0000000045', currency: null, bankKind: 'depot' }),
          entry({ iban: 'DE03500105170000000044', bankKind: 'savings', supported: false }),
        ],
        laterAt,
      );
      expect(await listing(sql, loginId)).toEqual([
        {
          position: 1,
          entry_kind: 'account',
          iban: 'DE57500105170000000042',
          depot_number: null,
          currency: 'EUR',
          bank_kind: 'checking',
          supported: true,
          listed_at: laterAt,
        },
        {
          position: 2,
          entry_kind: 'depot',
          iban: null,
          depot_number: '0000000045',
          currency: null,
          bank_kind: 'depot',
          supported: true,
          listed_at: laterAt,
        },
        {
          position: 3,
          entry_kind: 'account',
          iban: 'DE03500105170000000044',
          depot_number: null,
          currency: 'EUR',
          bank_kind: 'savings',
          supported: false,
          listed_at: laterAt,
        },
      ]);
    });
  });

  test('replaceListing with no entries leaves an empty listing', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      await runs.replaceListing(loginId, [entry({})], startedAt);
      await runs.replaceListing(loginId, [], laterAt);
      expect(await listing(sql, loginId)).toEqual([]);
    });
  });

  test('replaceListing is one transaction: a refused entry keeps the previous listing', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      await runs.replaceListing(loginId, [entry({})], startedAt);
      const refused = runs.replaceListing(loginId, [entry({ iban: 'DE30500105170000000043' }), entry({ currency: 'EURO' })], laterAt);
      expect(await refused.then(() => 'resolved').catch(() => 'rejected')).toBe('rejected');
      const kept = await listing(sql, loginId);
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatchObject({ iban: 'DE57500105170000000042', listed_at: startedAt });
    });
  });

  test('another login listing stays untouched', async () => {
    await withRuns(async ({ sql, runs, loginId }) => {
      const otherId = crypto.randomUUID();
      await sql`insert into bank_logins (id, login_key, bank_code, updated_at) values (${otherId}, ${otherId}, ${bankCode}, now())`;
      await runs.replaceListing(otherId, [entry({})], startedAt);
      await runs.replaceListing(loginId, [], laterAt);
      expect(await listing(sql, otherId)).toHaveLength(1);
    });
  });
});
