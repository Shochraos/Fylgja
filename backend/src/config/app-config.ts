import type { OidcSettings } from '../auth/auth-store';

export interface AppConfig {
  readonly productId: string | null;
  readonly registrationOpen: boolean;
  /** Whether the model forecasts the cash; off, nothing runs and everyone gets the averages. */
  readonly forecastModel: boolean;
  readonly oidc: OidcSettings | null;
}

export const defaultAppConfig: AppConfig = Object.freeze({
  productId: null,
  registrationOpen: false,
  forecastModel: true,
  oidc: null,
});

export const defaultConfigPath = '/config/config.yaml';

export function configPathFrom(env: Readonly<Record<string, string | undefined>>): string {
  const configured = env.CONFIG_FILE;
  return configured === undefined || configured === '' ? defaultConfigPath : configured;
}
