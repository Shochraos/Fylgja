import { describe, expect, test } from 'bun:test';
import { PostgresUserLookup } from '../../src/storage/postgres-user-lookup';
import { at, withManualData } from '../fixtures/manual-data';
import { databaseAvailable } from '../fixtures/test-database';

describe.skipIf(!databaseAvailable)('PostgresUserLookup', () => {
  test('finds an enabled user by the exact username in any case', async () => {
    await withManualData(async ({ db, sql }) => {
      const [anna]: { id: string }[] = await sql`
        insert into users (username, display_name, created_at, updated_at) values ('anna', 'Anna', ${at(0)}, ${at(0)}) returning id`;
      const lookup = new PostgresUserLookup(db);
      for (const username of ['anna', 'Anna', 'ANNA'])
        expect(await lookup.enabledByUsername(username)).toEqual({ id: anna?.id ?? '', username: 'anna', displayName: 'Anna' });
    });
  });

  test('finds no disabled, unknown or nearly matching user', async () => {
    await withManualData(async ({ db, sql }) => {
      await sql`
        insert into users (username, display_name, created_at, updated_at, disabled_at)
        values ('anna', 'Anna', ${at(0)}, ${at(0)}, ${at(1)}), ('annabel', 'Annabel', ${at(0)}, ${at(0)}, null)`;
      const lookup = new PostgresUserLookup(db);
      for (const username of ['anna', 'Anna', 'carol', 'ann', 'anna ', ' annabel', 'annabe', 'anna%', 'anna_el', ''])
        expect(await lookup.enabledByUsername(username)).toBeUndefined();
      expect(await lookup.enabledByUsername('Annabel')).toEqual({ id: expect.any(String), username: 'annabel', displayName: 'Annabel' });
    });
  });
});
