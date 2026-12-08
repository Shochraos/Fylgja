import { expect, test } from 'bun:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { accountDisplayName, depotDisplayName } from '../../src/storage/item-display-name';

const dialect = new PgDialect();

test('an account shows its display name and falls back to its account key', () => {
  expect(dialect.sqlToQuery(accountDisplayName()).sql).toBe('coalesce("accounts"."display_name", "accounts"."account_key")');
});

test('a depot shows its display name and falls back to its depot key', () => {
  expect(dialect.sqlToQuery(depotDisplayName()).sql).toBe('coalesce("depots"."display_name", "depots"."depot_key")');
});
