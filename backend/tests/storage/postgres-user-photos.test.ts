import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresUserPhotos } from '../../src/storage/postgres-user-photos';
import { seedBareUser } from '../fixtures/held-data';
import { oneWhileHeld, outcomeOf } from '../fixtures/held-transaction-race';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const now = new Date('2026-12-07T10:00:00.000Z');
const later = new Date('2026-12-07T11:00:00.000Z');
const missingUser = '00000000-0000-4000-8000-000000000000';

const png = {
  contentType: 'image/png',
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x00, 0xff]),
} as const;
const jpeg = { contentType: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x00, 0xff]) } as const;

async function withPhotos(
  run: (photos: PostgresUserPhotos, sql: SQL, race: RaceDatabase) => Promise<void>,
  isolation?: 'repeatable read',
): Promise<void> {
  await withTestDatabase(async (database) => {
    await withClient(database, async (sql) => {
      if (isolation !== undefined) await sql.unsafe(`alter database ${database.name} set default_transaction_isolation = '${isolation}'`);
      const db = openDatabase(database);
      try {
        await run(new PostgresUserPhotos(db), sql, { database, db, sql });
      } finally {
        await closeDatabase(db);
      }
    });
  });
}

describe.skipIf(!databaseAvailable)('PostgresUserPhotos', () => {
  test('without a photo read is undefined and exists is false', async () => {
    await withPhotos(async (photos, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      expect(await photos.read(userId)).toBeUndefined();
      expect(await photos.exists(userId)).toBe(false);
    });
  });

  test('a stored photo reads back as a plain Uint8Array with identical bytes', async () => {
    await withPhotos(async (photos, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      expect(await photos.replace(userId, png, now)).toBe('saved');
      const stored = await photos.read(userId);
      expect(stored?.contentType).toBe('image/png');
      expect(stored?.bytes.constructor).toBe(Uint8Array);
      expect([...(stored?.bytes ?? [])]).toEqual([...png.bytes]);
      expect(await photos.exists(userId)).toBe(true);
    });
  });

  test('a replace for a user deleted before the write is userMissing and stores nothing', async () => {
    await withPhotos(async (photos, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await sql`delete from users where id = ${userId}`;
      expect(await photos.replace(userId, png, now)).toBe('userMissing');
      expect(await photos.replace(missingUser, png, now)).toBe('userMissing');
      const [row]: { n: number }[] = await sql`select count(*)::int as n from user_photos`;
      expect(row?.n).toBe(0);
    });
  });

  test('a second replace overwrites the photo and its date', async () => {
    await withPhotos(async (photos, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await photos.replace(userId, png, now);
      await photos.replace(userId, jpeg, later);
      const stored = await photos.read(userId);
      expect(stored?.contentType).toBe('image/jpeg');
      expect([...(stored?.bytes ?? [])]).toEqual([...jpeg.bytes]);
      const [row]: { updated_at: Date; n: number }[] = await sql`
        select max(updated_at) as updated_at, count(*)::int as n from user_photos where user_id = ${userId}`;
      expect(row).toEqual({ updated_at: later, n: 1 });
    });
  });

  test('remove deletes only the caller photo and is idempotent', async () => {
    await withPhotos(async (photos, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      await photos.replace(alice, png, now);
      await photos.replace(bob, jpeg, now);
      await photos.remove(alice);
      await photos.remove(alice);
      expect(await photos.exists(alice)).toBe(false);
      expect(await photos.read(alice)).toBeUndefined();
      expect(await photos.exists(bob)).toBe(true);
    });
  });

  test('an uppercase user ID replaces, reads, checks and removes the same row', async () => {
    await withPhotos(async (photos, sql) => {
      const userId = await seedBareUser(sql, 'alice');
      await photos.replace(userId.toUpperCase(), png, now);
      expect(await photos.exists(userId)).toBe(true);
      expect(await photos.exists(userId.toUpperCase())).toBe(true);
      expect((await photos.read(userId.toUpperCase()))?.contentType).toBe('image/png');
      await photos.remove(userId.toUpperCase());
      expect(await photos.exists(userId)).toBe(false);
    });
  });
});

describe.skipIf(!databaseAvailable)('PostgresUserPhotos under a repeatable read default', () => {
  test('a replace waits for a concurrent insert of the row and then overwrites it', async () => {
    await withPhotos(async (photos, sql, race) => {
      const userId = await seedBareUser(sql, 'alice');
      const result = await oneWhileHeld(
        race,
        (holder) => holder`
          insert into user_photos (user_id, content_type, bytes, updated_at)
          values (${userId}, 'image/png', ${Buffer.from(png.bytes)}, now())`,
        (db) => new PostgresUserPhotos(db).replace(userId, jpeg, later),
      );
      expect(outcomeOf(result)).toBe('saved');
      expect((await photos.read(userId))?.contentType).toBe('image/jpeg');
    }, 'repeatable read');
  });
});
