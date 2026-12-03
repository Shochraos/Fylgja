import { accountDay, daysBefore, isIngDate } from '../banking/fints/checks';
import type { IngAccount } from '../banking/fints/ing-connection';
import { isValidIngSettings } from '../banking/fints/ing-reader';
import { isAccountKey } from '../banking/state-values';
import type { StoreSettingsProblem } from './store-settings';

export type LiveCommand =
  | { readonly kind: 'read'; readonly from: string; readonly to: string; readonly diagnose: boolean }
  | { readonly kind: 'accounts' }
  | { readonly kind: 'reset-auth'; readonly discardSession: boolean }
  | { readonly kind: 'recover' }
  | { readonly kind: 'import'; readonly file: string };

export interface LiveConfig {
  readonly productId: string;
  readonly accounts: readonly IngAccount[];
}

export interface ConfigOptions {
  readonly requireAccounts: boolean;
}

export type ConfigProblem =
  | 'accountsInvalid'
  | 'accountsConflict'
  | 'accountKeyMissing'
  | 'accountKeyInvalid'
  | 'ibanMissing'
  | 'ibanInvalid'
  | 'productIdMissing'
  | 'productIdInvalid';

export type SetupProblem =
  | 'usage'
  | 'windowInvalid'
  | ConfigProblem
  | StoreSettingsProblem
  | 'importFileUnreadable'
  | 'databaseUnavailable';

const windowDays = 90;
const diagnoseFlag = '--diagnose';
const discardSessionFlag = '--discard-session';
const maxAccountKeyLength = 256;
const maxAccounts = 10;

export const setupMessages: Readonly<Record<SetupProblem, string>> = {
  usage:
    'Usage: read --from=YYYY-MM-DD --to=YYYY-MM-DD [--diagnose] | accounts | reset-auth [--discard-session] | recover | import --file=PATH',
  windowInvalid: 'Choose closed days within the last 90 days, with --from on or before --to.',
  accountsInvalid:
    'FINANCE_TRACKER_ACCOUNTS must list 1 to 10 entries as name=IBAN, separated by commas, with unique names and valid ING IBANs.',
  accountsConflict: 'Set either FINANCE_TRACKER_ACCOUNTS or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN, not both.',
  accountKeyMissing: 'Set FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN, first.',
  accountKeyInvalid: 'FINANCE_TRACKER_ACCOUNT_KEY must be 1 to 256 characters, not only spaces, and without control characters.',
  ibanMissing: 'Set FINANCE_TRACKER_IBAN to the IBAN of the ING account first.',
  ibanInvalid: 'FINANCE_TRACKER_IBAN must be a valid ING IBAN: DE, two check digits, 50010517 and ten digits.',
  productIdMissing: 'Set FINANCE_TRACKER_PRODUCT_ID to your registered FinTS product ID first.',
  productIdInvalid: 'FINANCE_TRACKER_PRODUCT_ID must be 1 to 25 letters, digits, - or _.',
  databaseUrlMissing: 'Set DATABASE_URL to the PostgreSQL connection URL first.',
  databaseUrlInvalid: 'DATABASE_URL must be a postgres:// or postgresql:// URL.',
  sessionKeyMissing: 'Set FINANCE_TRACKER_SESSION_KEY first. Generate one with openssl rand -base64 32.',
  sessionKeyInvalid: 'FINANCE_TRACKER_SESSION_KEY must be 32 bytes in base64. Generate one with openssl rand -base64 32.',
  importFileUnreadable:
    'Could not read the file given by --file. It must be a regular UTF-8 file of at most 16 MiB that the user running this command can read; in Docker, that is the container user.',
  databaseUnavailable: 'Could not open or migrate the database at DATABASE_URL. Check that it is running and reachable.',
};

function parseOptions(args: readonly string[], allowed: readonly string[]): Map<string, string> | undefined {
  const options = new Map<string, string>();
  for (const arg of args) {
    const match = /^--([a-z]+)=(.+)$/s.exec(arg);
    const name = match?.[1];
    const value = match?.[2];
    if (name === undefined || value === undefined || !allowed.includes(name) || options.has(name)) return undefined;
    options.set(name, value);
  }
  return options;
}

function parseRead(rest: readonly string[]): LiveCommand | undefined {
  const flags = rest.filter((arg) => arg === diagnoseFlag).length;
  const options = parseOptions(
    rest.filter((arg) => arg !== diagnoseFlag),
    ['from', 'to'],
  );
  const from = options?.get('from');
  const to = options?.get('to');
  if (flags > 1 || from === undefined || to === undefined) return undefined;
  return { kind: 'read', from, to, diagnose: flags === 1 };
}

function parseResetAuth(rest: readonly string[]): LiveCommand | undefined {
  if (rest.length === 0) return { kind: 'reset-auth', discardSession: false };
  return rest.length === 1 && rest[0] === discardSessionFlag ? { kind: 'reset-auth', discardSession: true } : undefined;
}

export function parseCommand(args: readonly string[]): LiveCommand | undefined {
  const [command, ...rest] = args;
  if (command === 'read') return parseRead(rest);
  if (command === 'reset-auth') return parseResetAuth(rest);
  if (command === 'recover' || command === 'accounts') return rest.length === 0 ? { kind: command } : undefined;
  if (command === 'import') {
    const file = parseOptions(rest, ['file'])?.get('file');
    return file === undefined ? undefined : { kind: 'import', file };
  }
  return undefined;
}

export function checkWindow(from: string, to: string, now: Date): boolean {
  if (!isIngDate(from) || !isIngDate(to) || from > to) return false;
  const today = accountDay(now);
  return to < today && from >= daysBefore(today, windowDays);
}

function isConfiguredKey(accountKey: string): boolean {
  return isAccountKey(accountKey) && accountKey.length <= maxAccountKeyLength;
}

function parseEntry(text: string): IngAccount | undefined {
  const parts = text.split('=').map((part) => part.trim());
  const [accountKey, iban] = parts;
  if (parts.length !== 2 || accountKey === undefined || iban === undefined) return undefined;
  if (!isConfiguredKey(accountKey) || !/^DE\d{20}$/.test(iban)) return undefined;
  return { accountKey, iban };
}

function parseAccountList(list: string): readonly IngAccount[] | 'accountsInvalid' {
  const entries = list.split(',');
  if (entries.length > maxAccounts) return 'accountsInvalid';
  const accounts = entries.map(parseEntry);
  if (!accounts.every((account) => account !== undefined)) return 'accountsInvalid';
  const unique = (values: readonly string[]) => new Set(values).size === values.length;
  if (!unique(accounts.map((account) => account.accountKey)) || !unique(accounts.map((account) => account.iban))) return 'accountsInvalid';
  return accounts;
}

function readLegacyAccount(
  env: Readonly<Record<string, string | undefined>>,
  options: ConfigOptions,
): readonly IngAccount[] | ConfigProblem {
  const accountKey = env.FINANCE_TRACKER_ACCOUNT_KEY;
  const iban = env.FINANCE_TRACKER_IBAN;
  if (!accountKey && !iban && !options.requireAccounts) return [];
  if (!accountKey) return 'accountKeyMissing';
  if (!isConfiguredKey(accountKey)) return 'accountKeyInvalid';
  if (!iban) return 'ibanMissing';
  if (!/^DE\d{20}$/.test(iban)) return 'ibanInvalid';
  return [{ accountKey, iban }];
}

function readAccounts(env: Readonly<Record<string, string | undefined>>, options: ConfigOptions): readonly IngAccount[] | ConfigProblem {
  const list = env.FINANCE_TRACKER_ACCOUNTS;
  if (!list) return readLegacyAccount(env, options);
  if (env.FINANCE_TRACKER_ACCOUNT_KEY || env.FINANCE_TRACKER_IBAN) return 'accountsConflict';
  return parseAccountList(list);
}

export function readLiveConfig(env: Readonly<Record<string, string | undefined>>, options: ConfigOptions): LiveConfig | ConfigProblem {
  const accounts = readAccounts(env, options);
  if (typeof accounts === 'string') return accounts;
  const productId = env.FINANCE_TRACKER_PRODUCT_ID;
  if (!productId) return 'productIdMissing';
  if (!/^[A-Za-z0-9_-]{1,25}$/.test(productId)) return 'productIdInvalid';
  const invalid = env.FINANCE_TRACKER_ACCOUNTS ? 'accountsInvalid' : 'ibanInvalid';
  if (!accounts.every(({ accountKey, iban }) => isValidIngSettings({ accountKey, iban, productId }))) return invalid;
  return { productId, accounts };
}
