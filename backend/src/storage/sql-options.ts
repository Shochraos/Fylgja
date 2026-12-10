import { isAbsolute } from 'node:path';
import type { DatabaseSettings } from './database-settings';

export interface SqlOptions {
  readonly path?: string;
  readonly hostname: string;
  readonly port: number;
  readonly database: string;
  readonly username: string;
  readonly password: string;
  readonly tls: false;
  readonly adapter: 'postgres';
}

export const poolConnections = 10;

export function sqlOptions(settings: DatabaseSettings): SqlOptions {
  const { host, port, name: database, user: username, password } = settings;
  const connection = { port, database, username, password, tls: false, adapter: 'postgres' } as const;
  if (isAbsolute(host)) return { path: `${host}/.s.PGSQL.${port}`, hostname: 'localhost', ...connection };
  return { hostname: host, ...connection };
}
