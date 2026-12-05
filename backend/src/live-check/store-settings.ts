import { deriveSessionKey, type SessionKeyProblem } from '../crypto/session-key';

export interface StoreSettings {
  readonly databaseUrl: string;
  readonly sessionKey: CryptoKey;
}

export type StoreSettingsProblem = 'databaseUrlMissing' | 'databaseUrlInvalid' | SessionKeyProblem;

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
  const sessionKey = await deriveSessionKey(env.FINANCE_TRACKER_SESSION_KEY);
  if (typeof sessionKey === 'string') return sessionKey;
  return { databaseUrl, sessionKey };
}
