import { configPathFrom } from '../config/app-config';
import { type ConfigLoadProblem, loadAppConfig } from '../config/config-loader';

export type ProductIdProblem = { readonly kind: 'productIdMissing' } | ConfigLoadProblem;

export async function readProductId(env: Readonly<Record<string, string | undefined>>): Promise<string | ProductIdProblem> {
  const config = await loadAppConfig(configPathFrom(env), 'readOnly');
  if ('kind' in config) return config.kind === 'configMissing' ? { kind: 'productIdMissing' } : config;
  return config.productId ?? { kind: 'productIdMissing' };
}
