import { applyOidcPlan, type OidcPlan } from '../auth/oidc-settings';
import type { SyncTime } from '../sync-jobs/sync-time';
import type { AppConfig } from './app-config';

export interface SyncChange {
  readonly enabled?: boolean;
  readonly time?: SyncTime;
}

export interface SettingsChange {
  readonly registrationOpen?: boolean;
  readonly oidc?: OidcPlan;
  readonly sync?: SyncChange;
  readonly productId?: string | null;
}

export async function changedConfig(
  sessionKey: CryptoKey,
  current: AppConfig,
  change: SettingsChange,
): Promise<AppConfig | 'invalidRequest'> {
  const oidc = change.oidc === undefined ? current.oidc : await applyOidcPlan(sessionKey, current.oidc, change.oidc);
  if (oidc === 'invalidRequest') return oidc;
  return {
    sync: { enabled: change.sync?.enabled ?? current.sync.enabled, time: change.sync?.time ?? current.sync.time },
    productId: change.productId === undefined ? current.productId : change.productId,
    registrationOpen: change.registrationOpen ?? current.registrationOpen,
    oidc,
  };
}
