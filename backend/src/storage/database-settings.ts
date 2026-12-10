export interface DatabaseSettings {
  readonly host: string;
  readonly port: number;
  readonly name: string;
  readonly user: string;
  readonly password: string;
}

export type DatabaseSettingsProblem =
  | 'databasePasswordMissing'
  | 'databasePasswordPlaceholder'
  | 'databasePortInvalid'
  | 'databaseSettingInvalid';

type Env = Readonly<Record<string, string | undefined>>;

const defaultHost = 'postgres';
const defaultPort = 5432;
const defaultName = 'finance';
const defaultUser = 'finance';
const placeholderPassword = 'CHANGE_ME';
const controlCharacter = /\p{Cc}/u;

function readPort(text: string | undefined): number | 'databasePortInvalid' {
  if (!text) return defaultPort;
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0;
  return port >= 1 && port <= 65_535 ? port : 'databasePortInvalid';
}

function isUsable(value: string): boolean {
  return value !== '' && !controlCharacter.test(value);
}

export function readDatabaseSettings(env: Env): DatabaseSettings | DatabaseSettingsProblem {
  const password = env.DATABASE_PASSWORD;
  if (!password) return 'databasePasswordMissing';
  if (password === placeholderPassword) return 'databasePasswordPlaceholder';
  const port = readPort(env.DATABASE_PORT);
  if (port === 'databasePortInvalid') return port;
  const host = env.DATABASE_HOST || defaultHost;
  const name = env.DATABASE_NAME || defaultName;
  const user = env.DATABASE_USER || defaultUser;
  if (![host, name, user].every(isUsable)) return 'databaseSettingInvalid';
  return { host, port, name, user, password };
}
