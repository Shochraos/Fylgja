import { deriveSessionKey, type SessionKeyProblem } from '../crypto/session-key';
import { type DatabaseSettings, type DatabaseSettingsProblem, readDatabaseSettings } from '../storage/database-settings';

export interface StoreSettings {
  readonly database: DatabaseSettings;
  readonly sessionKey: CryptoKey;
}

export type StoreSettingsProblem = DatabaseSettingsProblem | SessionKeyProblem;

export async function readStoreSettings(env: Readonly<Record<string, string | undefined>>): Promise<StoreSettings | StoreSettingsProblem> {
  const database = readDatabaseSettings(env);
  if (typeof database === 'string') return database;
  const sessionKey = await deriveSessionKey(env.FINANCE_TRACKER_SESSION_KEY);
  if (typeof sessionKey === 'string') return sessionKey;
  return { database, sessionKey };
}
