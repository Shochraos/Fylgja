import type { DatabaseSettings } from '../../src/storage/database-settings';

const defaultPort = 5432;
const unusedPassword = 'unused';

export function databaseSettingsFromUrl(url: string): DatabaseSettings {
  const parsed = new URL(url);
  return {
    host: parsed.searchParams.get('host') || decodeURIComponent(parsed.hostname),
    port: parsed.port === '' ? defaultPort : Number(parsed.port),
    name: decodeURIComponent(parsed.pathname.slice(1)),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password) || unusedPassword,
  };
}
