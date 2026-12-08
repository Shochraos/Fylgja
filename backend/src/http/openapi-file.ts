import { readFileSync } from 'node:fs';
import { generateSpecs } from 'hono-openapi';
import { defaultAppConfig } from '../config/app-config';
import { ConfigStore } from '../config/config-store';
import { closeDatabase, openDatabase } from '../storage/database';
import { createApi } from './api';
import { createAppContext } from './app-context';

export const openApiFileUrl = new URL('../../openapi/openapi.json', import.meta.url);

const packageUrl = new URL('../../package.json', import.meta.url);

const offlineDatabase = { host: '127.0.0.1', port: 1, name: 'openapi', user: 'openapi', password: 'unused' };
const offlineConfigPath = '/nonexistent/openapi/config.yaml';

const description =
  'JSON API of Finance Tracker. All routes answer with JSON, except GET /api/profile/photo, which answers the image itself, and GET /api/export/bookings, which answers a CSV file. Requests other than GET need Content-Type: application/json and an Origin header equal to the public URL of the app.';

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1));
  return Object.fromEntries(entries.map(([key, entry]) => [key, sortedKeys(entry)]));
}

function packageVersion(): string {
  const { version } = JSON.parse(readFileSync(packageUrl, 'utf8')) as { version: string };
  return version;
}

export async function openApiFileText(): Promise<string> {
  const db = openDatabase(offlineDatabase);
  try {
    const sessionKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const settings = { database: offlineDatabase, sessionKey, publicUrl: undefined, trustedProxies: [], configPath: offlineConfigPath };
    const config = new ConfigStore(offlineConfigPath, defaultAppConfig, async () => 'configUnwritable');
    const document = await generateSpecs(createApi(createAppContext(db, settings, config, () => new Date(0))), {
      documentation: {
        info: { title: 'Finance Tracker API', version: packageVersion(), description },
        components: { securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'ft_session' } } },
        security: [{ sessionCookie: [] }],
      },
      defaultValidationErrorResponse: false,
    });
    return `${JSON.stringify(sortedKeys(document), null, 2)}\n`;
  } finally {
    await closeDatabase(db);
  }
}
