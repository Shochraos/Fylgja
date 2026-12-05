import { type AppConfig, defaultAppConfig } from './app-config';
import { type ConfigDocumentProblem, parseConfigDocument, serializeConfigDocument } from './config-document';
import { readConfigText, writeConfigText } from './config-file';

export type ConfigLoadProblem =
  | ConfigDocumentProblem
  | { readonly kind: 'configUnreadable' }
  | { readonly kind: 'configUnwritable' }
  | { readonly kind: 'configMissing' };

async function createDefault(path: string): Promise<AppConfig | ConfigLoadProblem> {
  const written = await writeConfigText(path, serializeConfigDocument(defaultAppConfig));
  return written === 'written' ? defaultAppConfig : { kind: 'configUnwritable' };
}

export async function loadAppConfig(path: string, mode: 'createDefault' | 'readOnly'): Promise<AppConfig | ConfigLoadProblem> {
  const text = await readConfigText(path);
  if (text === 'configUnreadable') return { kind: 'configUnreadable' };
  if (text === 'missing') return mode === 'createDefault' ? createDefault(path) : { kind: 'configMissing' };
  return parseConfigDocument(text);
}
