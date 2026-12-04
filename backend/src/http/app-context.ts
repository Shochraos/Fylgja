import type { SessionStore, SettingsStore, SetupStore, UserStore } from '../auth/auth-store';
import { SignInThrottle } from '../auth/sign-in-throttle';
import type { Database } from '../storage/database';
import { PostgresAppSettingsStore } from '../storage/postgres-app-settings';
import { PostgresSessionStore } from '../storage/postgres-sessions';
import { PostgresSetupStore } from '../storage/postgres-setup';
import { PostgresUserStore } from '../storage/postgres-users';
import { users } from '../storage/schema';
import type { ServerSettings } from './server-settings';

export interface AppContext {
  readonly db: Database;
  readonly sessionKey: CryptoKey;
  readonly settings: ServerSettings;
  readonly clock: () => Date;
  readonly users: UserStore;
  readonly sessions: SessionStore;
  readonly setup: SetupStore;
  readonly appSettings: SettingsStore;
  readonly throttle: SignInThrottle;
  readonly setupNeeded: () => Promise<boolean>;
}

async function noUserExists(db: Database): Promise<boolean> {
  return (await db.select({ id: users.id }).from(users).limit(1)).length === 0;
}

export function createAppContext(db: Database, settings: ServerSettings, clock: () => Date): AppContext {
  return {
    db,
    sessionKey: settings.sessionKey,
    settings,
    clock,
    users: new PostgresUserStore(db),
    sessions: new PostgresSessionStore(db),
    setup: new PostgresSetupStore(db),
    appSettings: new PostgresAppSettingsStore(db),
    throttle: new SignInThrottle(() => clock().getTime()),
    setupNeeded: () => noUserExists(db),
  };
}
