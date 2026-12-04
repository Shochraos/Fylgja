import type { AccessStore } from '../access/item-access';
import type { IdentityStore, OidcFlowStore, SessionStore, SettingsStore, SetupStore, UserAdminStore, UserStore } from '../auth/auth-store';
import { OidcClient } from '../auth/oidc-client';
import { SignInThrottle } from '../auth/sign-in-throttle';
import type { Database } from '../storage/database';
import { PostgresAccessStore } from '../storage/postgres-access';
import { PostgresAccountReads } from '../storage/postgres-account-reads';
import { PostgresAppSettingsStore } from '../storage/postgres-app-settings';
import { PostgresDepotReads } from '../storage/postgres-depot-reads';
import { PostgresIdentityStore } from '../storage/postgres-identities';
import { PostgresOidcFlowStore } from '../storage/postgres-oidc-flows';
import { PostgresSessionStore } from '../storage/postgres-sessions';
import { PostgresSetupStore } from '../storage/postgres-setup';
import { PostgresUserAdminStore } from '../storage/postgres-user-admin';
import { PostgresUserStore } from '../storage/postgres-users';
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
  readonly userAdmin: UserAdminStore;
  readonly access: AccessStore;
  readonly accountReads: PostgresAccountReads;
  readonly depotReads: PostgresDepotReads;
  readonly flows: OidcFlowStore;
  readonly identities: IdentityStore;
  readonly oidc: OidcClient;
}

export function createAppContext(
  db: Database,
  settings: ServerSettings,
  clock: () => Date,
  oidc: OidcClient = new OidcClient(),
): AppContext {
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
    userAdmin: new PostgresUserAdminStore(db),
    access: new PostgresAccessStore(db),
    accountReads: new PostgresAccountReads(db),
    depotReads: new PostgresDepotReads(db),
    flows: new PostgresOidcFlowStore(db),
    identities: new PostgresIdentityStore(db),
    oidc,
  };
}
