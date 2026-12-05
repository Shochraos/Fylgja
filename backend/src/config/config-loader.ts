import { type AppConfig, defaultAppConfig } from './app-config';
import { type ConfigDocumentProblem, parseConfigDocument, serializeConfigDocument } from './config-document';
import { readConfigText, writeConfigText } from './config-file';

export type ConfigLoadProblem =
  | ConfigDocumentProblem
  | { readonly kind: 'configUnreadable' }
  | { readonly kind: 'configUnwritable' }
  | { readonly kind: 'configMissing' };

export type ConfigFileProblem = Exclude<ConfigLoadProblem, { readonly kind: 'configMissing' }>;

async function createDefault(path: string): Promise<AppConfig | ConfigFileProblem> {
  const written = await writeConfigText(path, serializeConfigDocument(defaultAppConfig));
  return written === 'written' ? defaultAppConfig : { kind: 'configUnwritable' };
}

export function loadAppConfig(path: string, mode: 'createDefault'): Promise<AppConfig | ConfigFileProblem>;
export function loadAppConfig(path: string, mode: 'createDefault' | 'readOnly'): Promise<AppConfig | ConfigLoadProblem>;
export async function loadAppConfig(path: string, mode: 'createDefault' | 'readOnly'): Promise<AppConfig | ConfigLoadProblem> {
  const text = await readConfigText(path);
  if (text === 'configUnreadable') return { kind: 'configUnreadable' };
  if (text === 'missing') return mode === 'createDefault' ? createDefault(path) : { kind: 'configMissing' };
  return parseConfigDocument(text);
}
