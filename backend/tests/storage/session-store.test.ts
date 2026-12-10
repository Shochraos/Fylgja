import { describe, expect, test } from 'bun:test';
import { newSessionToken } from '../../src/auth/session-token';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresSessionStore } from '../../src/storage/postgres-sessions';
import { seedBareUser } from '../fixtures/held-data';
import { oneWhileHeld, outcomeOf } from '../fixtures/held-transaction-race';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const start = new Date('2026-12-04T10:00:00.000Z');

describe.skipIf(!databaseAvailable)('session store', () => {
  test('a token hash names exactly one session: a second session with the same hash is refused', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const sessions = new PostgresSessionStore(db);
          const vera = await seedBareUser(sql, 'vera');
          const { hash } = newSessionToken();
          const session = await sessions.create(vera, hash, start);
          expect(session).toEqual({ id: expect.any(String), userId: vera, createdAt: start, lastSeenAt: start });
          await expect(sessions.create(vera, hash, new Date(start.getTime() + 1))).rejects.toThrow();
          expect(await sql`select id from sessions where user_id = ${vera}`).toEqual([{ id: session?.id }]);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('a session for a verified password waits for a password write in progress and is refused once the hash has changed', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const walt = await seedBareUser(sql, 'walt');
          await sql`update users set password_hash = 'old hash' where id = ${walt}`;
          const refused = await oneWhileHeld(
            { database, db, sql },
            (holder) => holder`update users set password_hash = 'new hash' where id = ${walt}`,
            (waiting) => new PostgresSessionStore(waiting).create(walt, newSessionToken().hash, start, 'old hash'),
          );
          expect(outcomeOf(refused)).toBeUndefined();
          expect(await sql`select id from sessions where user_id = ${walt}`).toEqual([]);
          const issued = await new PostgresSessionStore(db).create(walt, newSessionToken().hash, start, 'new hash');
          expect(issued).toMatchObject({ userId: walt });
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
