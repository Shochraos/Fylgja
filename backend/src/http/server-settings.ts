import { configPathFrom } from '../config/app-config';
import { deriveSessionKey, type SessionKeyProblem } from '../crypto/session-key';
import { certificateChecksDisabled, type TlsVerificationProblem } from '../crypto/tls-verification';
import { type DatabaseSettings, type DatabaseSettingsProblem, readDatabaseSettings } from '../storage/database-settings';
import { type ParsedCidr, parseTrustedProxies } from './trusted-proxy';

interface StoreSettings {
  readonly database: DatabaseSettings;
  readonly sessionKey: CryptoKey;
}

type StoreSettingsProblem = DatabaseSettingsProblem | SessionKeyProblem;

async function readStoreSettings(env: Readonly<Record<string, string | undefined>>): Promise<StoreSettings | StoreSettingsProblem> {
  const database = readDatabaseSettings(env);
  if (typeof database === 'string') return database;
  const sessionKey = await deriveSessionKey(env.SESSION_KEY);
  if (typeof sessionKey === 'string') return sessionKey;
  return { database, sessionKey };
}

export interface ServerSettings {
  readonly database: DatabaseSettings;
  readonly sessionKey: CryptoKey;
  readonly publicUrl: URL | undefined;
  readonly trustedProxies: readonly ParsedCidr[];
  readonly configPath: string;
  readonly frontendDir?: string;
  /** The Python interpreter with the models; without it only known payees are sorted, and averages forecast the cash. */
  readonly mlPython?: string;
}

export type ServerSettingsProblem = StoreSettingsProblem | TlsVerificationProblem | 'publicUrlInvalid' | 'trustedProxyInvalid';

type Env = Readonly<Record<string, string | undefined>>;

const localHosts = ['localhost', '127.0.0.1'];

function parseUrl(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

function isOriginOnly(url: URL, text: string): boolean {
  const plainScheme = url.protocol === 'https:' || (url.protocol === 'http:' && localHosts.includes(url.hostname));
  const bare = url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === '';
  return plainScheme && bare && !/[?#]/.test(text);
}

function readPublicUrl(text: string | undefined): URL | undefined | 'publicUrlInvalid' {
  if (!text) return undefined;
  const url = parseUrl(text);
  return url !== undefined && isOriginOnly(url, text) ? new URL(url.origin) : 'publicUrlInvalid';
}

export async function readServerSettings(env: Env): Promise<ServerSettings | ServerSettingsProblem> {
  if (certificateChecksDisabled(env)) return 'tlsVerificationDisabled';
  const store = await readStoreSettings(env);
  if (typeof store === 'string') return store;
  const publicUrl = readPublicUrl(env.PUBLIC_URL);
  if (publicUrl === 'publicUrlInvalid') return publicUrl;
  const proxyText = env.TRUSTED_PROXY;
  const trustedProxies = proxyText ? parseTrustedProxies(proxyText) : [];
  if (trustedProxies === undefined) return 'trustedProxyInvalid';
  const { FRONTEND_DIR: frontendDir, ML_PYTHON: mlPython } = env;
  const optional = { ...(frontendDir ? { frontendDir } : {}), ...(mlPython ? { mlPython } : {}) };
  return { ...store, publicUrl, trustedProxies, configPath: configPathFrom(env), ...optional };
}
