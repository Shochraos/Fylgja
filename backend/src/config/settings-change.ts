import { applyOidcPlan, type OidcPlan } from '../auth/oidc-settings';
import type { AppConfig } from './app-config';

export interface SettingsChange {
  readonly registrationOpen?: boolean;
  readonly forecastModel?: boolean;
  readonly oidc?: OidcPlan;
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
    productId: change.productId === undefined ? current.productId : change.productId,
    registrationOpen: change.registrationOpen ?? current.registrationOpen,
    forecastModel: change.forecastModel ?? current.forecastModel,
    oidc,
  };
}
