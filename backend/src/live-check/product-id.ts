import { configPathFrom } from '../config/app-config';
import { type ConfigFileProblem, loadAppConfig } from '../config/config-loader';

export type ProductIdProblem = { readonly kind: 'productIdMissing' } | ConfigFileProblem;

export async function readProductId(env: Readonly<Record<string, string | undefined>>): Promise<string | ProductIdProblem> {
  const config = await loadAppConfig(configPathFrom(env), 'readOnly');
  if ('kind' in config) return config.kind === 'configMissing' ? { kind: 'productIdMissing' } : config;
  return config.productId ?? { kind: 'productIdMissing' };
}
