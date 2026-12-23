import type { OidcSettings } from '../auth/auth-store';
import { parseOidcClientId, parseOidcIssuer, parseOidcLabel } from '../auth/oidc-fields';
import { isValidProductId } from '../banking/fints/ing-profile';
import { type AppConfig, defaultAppConfig } from './app-config';

export type ConfigPath =
  | 'version'
  | 'fints'
  | 'fints.productId'
  | 'registration'
  | 'registration.open'
  | 'forecast'
  | 'forecast.model'
  | 'oidc'
  | 'oidc.issuer'
  | 'oidc.clientId'
  | 'oidc.label'
  | 'oidc.clientSecret';

export type ConfigDocumentProblem =
  | { readonly kind: 'configSyntaxInvalid' }
  | { readonly kind: 'configKeyUnknown' }
  | { readonly kind: 'configVersionUnsupported' }
  | { readonly kind: 'configValueInvalid'; readonly path: ConfigPath };

type Mapping = Readonly<Record<string, unknown>>;

const supportedVersion = 1;
const minimumSealedBytes = 1 + 12 + 16;
const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const sectionKeys: Readonly<Record<string, readonly string[]>> = {
  fints: ['productId'],
  registration: ['open'],
  forecast: ['model'],
  oidc: ['issuer', 'clientId', 'label', 'clientSecret'],
};
const topLevelKeys = ['version', ...Object.keys(sectionKeys)];

class InvalidValue {
  constructor(readonly path: ConfigPath) {}
}

function isMapping(value: unknown): value is Mapping {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

function hasOnlyKeys(mapping: Mapping, allowed: readonly string[]): boolean {
  return Object.keys(mapping).every((key) => allowed.includes(key));
}

function hasUnknownKey(document: Mapping): boolean {
  if (!hasOnlyKeys(document, topLevelKeys)) return true;
  return Object.entries(sectionKeys).some(([section, keys]) => {
    const value = document[section];
    return isMapping(value) && !hasOnlyKeys(value, keys);
  });
}

function required<T>(value: T | undefined, path: ConfigPath): T {
  if (value === undefined) throw new InvalidValue(path);
  return value;
}

function section(document: Mapping, path: 'fints' | 'registration' | 'forecast'): Mapping {
  const value = document[path];
  if (!isMapping(value)) throw new InvalidValue(path);
  return value;
}

function booleanAt(mapping: Mapping, key: string, path: ConfigPath): boolean {
  const value = mapping[key];
  return required(typeof value === 'boolean' ? value : undefined, path);
}

function productId(document: Mapping): string | null {
  const value = section(document, 'fints').productId;
  if (value === null) return null;
  return required(isValidProductId(value) ? value : undefined, 'fints.productId');
}

function sealedSecret(value: unknown): Uint8Array | undefined {
  if (typeof value !== 'string' || !base64Pattern.test(value)) return undefined;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value || bytes.length < minimumSealedBytes) return undefined;
  return new Uint8Array(bytes);
}

function oidcSettings(document: Mapping): OidcSettings | null {
  const value = document.oidc;
  if (value === null) return null;
  if (!isMapping(value)) throw new InvalidValue('oidc');
  const issuer = required(parseOidcIssuer(value.issuer), 'oidc.issuer').href;
  const clientId = required(parseOidcClientId(value.clientId), 'oidc.clientId');
  const label = required(parseOidcLabel(value.label), 'oidc.label');
  const clientSecretCiphertext = required(sealedSecret(value.clientSecret), 'oidc.clientSecret');
  return { issuer, clientId, clientSecretCiphertext, label };
}

/** Release 1.1 wrote files without this section. */
function forecastModel(document: Mapping): boolean {
  if (!('forecast' in document)) return defaultAppConfig.forecastModel;
  return booleanAt(section(document, 'forecast'), 'model', 'forecast.model');
}

function appConfig(document: Mapping): AppConfig {
  const fintsProductId = productId(document);
  const registrationOpen = booleanAt(section(document, 'registration'), 'open', 'registration.open');
  return { productId: fintsProductId, registrationOpen, forecastModel: forecastModel(document), oidc: oidcSettings(document) };
}

function parsedYaml(text: string): unknown {
  try {
    return Bun.YAML.parse(text);
  } catch {
    return undefined;
  }
}

export function parseConfigDocument(text: string): AppConfig | ConfigDocumentProblem {
  const document = parsedYaml(text);
  if (!isMapping(document)) return { kind: 'configSyntaxInvalid' };
  if (!('version' in document)) return { kind: 'configValueInvalid', path: 'version' };
  if (document.version !== supportedVersion) return { kind: 'configVersionUnsupported' };
  if (hasUnknownKey(document)) return { kind: 'configKeyUnknown' };
  try {
    return appConfig(document);
  } catch (error) {
    if (error instanceof InvalidValue) return { kind: 'configValueInvalid', path: error.path };
    throw error;
  }
}

export function serializeConfigDocument(config: AppConfig): string {
  const { oidc } = config;
  const document = {
    version: supportedVersion,
    fints: { productId: config.productId },
    registration: { open: config.registrationOpen },
    forecast: { model: config.forecastModel },
    oidc:
      oidc === null
        ? null
        : {
            issuer: oidc.issuer,
            clientId: oidc.clientId,
            label: oidc.label,
            clientSecret: Buffer.from(oidc.clientSecretCiphertext).toString('base64'),
          },
  };
  return `${Bun.YAML.stringify(document, null, 2)}\n`;
}
