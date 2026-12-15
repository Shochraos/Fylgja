import type { OidcSettings } from '../auth/auth-store';

export interface AppConfig {
  readonly productId: string | null;
  readonly registrationOpen: boolean;
  readonly oidc: OidcSettings | null;
}

export const defaultAppConfig: AppConfig = Object.freeze({
  productId: null,
  registrationOpen: false,
  oidc: null,
});

export const defaultConfigPath = '/config/config.yaml';

export function configPathFrom(env: Readonly<Record<string, string | undefined>>): string {
  const configured = env.FINANCE_TRACKER_CONFIG_FILE;
  return configured === undefined || configured === '' ? defaultConfigPath : configured;
}
