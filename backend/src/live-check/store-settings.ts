import { parseSessionKey } from '../storage/session-cipher';

export interface StoreSettings {
  readonly databaseUrl: string;
  readonly sessionKey: CryptoKey;
}

export type StoreSettingsProblem = 'databaseUrlMissing' | 'databaseUrlInvalid' | 'sessionKeyMissing' | 'sessionKeyInvalid';

function isDatabaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'postgres:' || url.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

export async function readStoreSettings(env: Readonly<Record<string, string | undefined>>): Promise<StoreSettings | StoreSettingsProblem> {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) return 'databaseUrlMissing';
  if (!isDatabaseUrl(databaseUrl)) return 'databaseUrlInvalid';
  const encodedKey = env.FINANCE_TRACKER_SESSION_KEY;
  if (!encodedKey) return 'sessionKeyMissing';
  const sessionKey = await parseSessionKey(encodedKey);
  if (sessionKey === undefined) return 'sessionKeyInvalid';
  return { databaseUrl, sessionKey };
}
