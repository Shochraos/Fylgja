import { isValidProductId } from '../banking/fints/ing-profile';
import { readStoreSettings, type StoreSettingsProblem } from '../live-check/store-settings';
import type { DatabaseSettings } from '../storage/database-settings';
import { parseSyncTime, type SyncTime } from '../sync-jobs/sync-time';
import { type ParsedCidr, parseTrustedProxies } from './trusted-proxy';

export interface ServerSettings {
  readonly database: DatabaseSettings;
  readonly sessionKey: CryptoKey;
  readonly publicUrl: URL | undefined;
  readonly trustedProxies: readonly ParsedCidr[];
  readonly port: number;
  readonly productId?: string | undefined;
  readonly syncTime?: SyncTime | undefined;
}

export type ServerSettingsProblem =
  | StoreSettingsProblem
  | 'publicUrlInvalid'
  | 'trustedProxyInvalid'
  | 'portInvalid'
  | 'productIdInvalid'
  | 'syncTimeInvalid';

type Env = Readonly<Record<string, string | undefined>>;

const defaultPort = 8080;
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

function readPort(text: string | undefined): number | 'portInvalid' {
  if (!text) return defaultPort;
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0;
  return port >= 1 && port <= 65_535 ? port : 'portInvalid';
}

function readProductId(text: string | undefined): string | undefined | 'productIdInvalid' {
  if (!text) return undefined;
  return isValidProductId(text) ? text : 'productIdInvalid';
}

export async function readServerSettings(env: Env): Promise<ServerSettings | ServerSettingsProblem> {
  const store = await readStoreSettings(env);
  if (typeof store === 'string') return store;
  const publicUrl = readPublicUrl(env.FINANCE_TRACKER_PUBLIC_URL);
  if (publicUrl === 'publicUrlInvalid') return publicUrl;
  const proxyText = env.FINANCE_TRACKER_TRUSTED_PROXY;
  const trustedProxies = proxyText ? parseTrustedProxies(proxyText) : [];
  if (trustedProxies === undefined) return 'trustedProxyInvalid';
  const port = readPort(env.FINANCE_TRACKER_PORT);
  if (port === 'portInvalid') return port;
  const productId = readProductId(env.FINANCE_TRACKER_PRODUCT_ID);
  if (productId === 'productIdInvalid') return productId;
  const syncTime = parseSyncTime(env.FINANCE_TRACKER_SYNC_TIME);
  if (syncTime === 'syncTimeInvalid') return syncTime;
  return { ...store, publicUrl, trustedProxies, port, productId, ...(syncTime === 'off' ? {} : { syncTime }) };
}
