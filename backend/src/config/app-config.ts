import type { OidcSettings } from '../auth/auth-store';
import type { SyncTime } from '../sync-jobs/sync-time';

export interface SyncSettings {
  readonly enabled: boolean;
  readonly time: SyncTime;
}

export interface AppConfig {
  readonly sync: SyncSettings;
  readonly productId: string | null;
  readonly registrationOpen: boolean;
  readonly oidc: OidcSettings | null;
}

export const defaultAppConfig: AppConfig = Object.freeze({
  sync: Object.freeze({ enabled: true, time: Object.freeze({ hour: 6, minute: 0 }) }),
  productId: null,
  registrationOpen: false,
  oidc: null,
});

export const defaultConfigPath = '/config/config.yaml';

export function configPathFrom(env: Readonly<Record<string, string | undefined>>): string {
  const configured = env.FINANCE_TRACKER_CONFIG_FILE;
  return configured === undefined || configured === '' ? defaultConfigPath : configured;
}
