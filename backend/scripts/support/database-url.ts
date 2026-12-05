import type { DatabaseSettings } from '../../src/storage/database-settings';
import { defaultDatabasePort, unusedDatabasePassword } from './test-database-defaults';

function requiredPart(value: string, part: string): string {
  if (value === '') throw new Error(`The test database URL has no ${part}.`);
  return value;
}

export function databaseSettingsFromUrl(url: string): DatabaseSettings {
  const parsed = new URL(url);
  return {
    host: parsed.searchParams.get('host') || decodeURIComponent(parsed.hostname),
    port: parsed.port === '' ? defaultDatabasePort : Number(parsed.port),
    name: requiredPart(decodeURIComponent(parsed.pathname.slice(1)), 'database name'),
    user: requiredPart(decodeURIComponent(parsed.username), 'user'),
    password: decodeURIComponent(parsed.password) || unusedDatabasePassword,
  };
}
