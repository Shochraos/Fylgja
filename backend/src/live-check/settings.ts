import { normalizeUsername } from '../auth/username-policy';
import { accountDay, isIngDate } from '../banking/fints/checks';
import type { IngAccount, IngDepot } from '../banking/fints/ing-connection';
import { isValidIngAccount } from '../banking/fints/ing-profile';
import { maxAccountsPerLogin, maxDepotsPerLogin } from '../banking/login-limits';
import { earliestLookbackDay } from '../banking/lookback-limit';
import { isAccountKey } from '../banking/state-values';
import type { TlsVerificationProblem } from '../crypto/tls-verification';
import type { StoreSettingsProblem } from './store-settings';

type BareCommand =
  | { readonly kind: 'read'; readonly from: string; readonly to: string; readonly diagnose: boolean }
  | { readonly kind: 'accounts' }
  | { readonly kind: 'depot'; readonly diagnose: boolean }
  | { readonly kind: 'reset-auth'; readonly discardSession: boolean }
  | { readonly kind: 'recover' }
  | { readonly kind: 'import'; readonly file: string };

export type LiveCommand = BareCommand & { readonly owner?: string };

export interface LiveScope {
  readonly accounts: readonly IngAccount[];
  readonly depots: readonly IngDepot[];
}

export interface LiveConfig extends LiveScope {
  readonly productId: string;
}

export interface ConfigOptions {
  readonly requireAccounts: boolean;
  readonly requireDepots?: boolean;
}

export type ConfigProblem =
  | 'accountsInvalid'
  | 'accountsConflict'
  | 'accountKeyMissing'
  | 'accountKeyInvalid'
  | 'ibanMissing'
  | 'ibanInvalid'
  | 'depotsInvalid'
  | 'depotsMissing';

export type SetupProblem =
  | 'usage'
  | 'windowInvalid'
  | ConfigProblem
  | 'productIdMissing'
  | StoreSettingsProblem
  | TlsVerificationProblem
  | 'importFileUnreadable'
  | 'databaseUnavailable'
  | 'loginUnowned'
  | 'ownerUnknown';

const windowDays = 90;
const diagnoseFlag = '--diagnose';
const discardSessionFlag = '--discard-session';
const maxAccountKeyLength = 256;
const ownerPrefix = '--owner=';

export const setupMessages: Readonly<Record<SetupProblem, string>> = {
  usage:
    'Usage: read --from=YYYY-MM-DD --to=YYYY-MM-DD [--diagnose] | accounts | depot [--diagnose] | reset-auth [--discard-session] | recover | import --file=PATH [--owner=USERNAME]',
  windowInvalid: 'Choose closed days within the last 90 days, counting today, with --from on or before --to.',
  accountsInvalid:
    'FINANCE_TRACKER_ACCOUNTS must list 1 to 10 entries as name=IBAN, separated by commas, with unique names and valid ING IBANs.',
  accountsConflict: 'Set either FINANCE_TRACKER_ACCOUNTS or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN, not both.',
  accountKeyMissing: 'Set FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN, first.',
  accountKeyInvalid: 'FINANCE_TRACKER_ACCOUNT_KEY must be 1 to 256 characters, not only spaces, and without control characters.',
  ibanMissing: 'Set FINANCE_TRACKER_IBAN to the IBAN of the ING account first.',
  ibanInvalid: 'FINANCE_TRACKER_IBAN must be a valid ING IBAN: DE, two check digits, 50010517 and ten digits.',
  depotsInvalid:
    'FINANCE_TRACKER_DEPOTS must list 1 to 10 entries as name=depot number, separated by commas, with names that no other account or depot uses and different depot numbers of 1 to 10 digits.',
  depotsMissing:
    'Set FINANCE_TRACKER_DEPOTS to your securities depot as name=depot number first. The ING app shows the depot number with your depot.',
  productIdMissing: 'Set the FinTS product ID first: start the app once, then set productId through PUT /api/admin/settings.',
  databasePasswordMissing: 'Set DATABASE_PASSWORD to the database password first.',
  databasePasswordPlaceholder: 'Replace the placeholder CHANGE_ME in DATABASE_PASSWORD with the database password first.',
  tlsVerificationDisabled:
    'Remove NODE_TLS_REJECT_UNAUTHORIZED from the environment first. The bank and the OIDC provider are only contacted with certificate checks on.',
  databasePortInvalid: 'DATABASE_PORT must be a whole number from 1 to 65535.',
  databaseSettingInvalid: 'DATABASE_HOST, DATABASE_NAME and DATABASE_USER must not be empty or contain control characters.',
  sessionKeyMissing: 'Set FINANCE_TRACKER_SESSION_KEY to a passphrase of at least 20 characters first.',
  sessionKeyInvalid: 'FINANCE_TRACKER_SESSION_KEY must be a passphrase of 20 to 1024 characters.',
  importFileUnreadable:
    'Could not read the file given by --file. It must be a regular UTF-8 file of at most 16 MiB that the user running this command can read; in Docker, that is the container user.',
  databaseUnavailable: 'Could not open or migrate the database at DATABASE_HOST. Check that it is running and reachable.',
  loginUnowned: 'This bank login has no owner yet. Run the command again with --owner=<username> to make that user its owner.',
  ownerUnknown: '--owner must name an existing, enabled user. Nothing was saved.',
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

function parseRead(rest: readonly string[]): BareCommand | undefined {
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

function parseResetAuth(rest: readonly string[]): BareCommand | undefined {
  if (rest.length === 0) return { kind: 'reset-auth', discardSession: false };
  return rest.length === 1 && rest[0] === discardSessionFlag ? { kind: 'reset-auth', discardSession: true } : undefined;
}

function parseDepot(rest: readonly string[]): BareCommand | undefined {
  if (rest.length === 0) return { kind: 'depot', diagnose: false };
  return rest.length === 1 && rest[0] === diagnoseFlag ? { kind: 'depot', diagnose: true } : undefined;
}

function parseBareCommand(args: readonly string[]): BareCommand | undefined {
  const [command, ...rest] = args;
  if (command === 'read') return parseRead(rest);
  if (command === 'depot') return parseDepot(rest);
  if (command === 'reset-auth') return parseResetAuth(rest);
  if (command === 'recover' || command === 'accounts') return rest.length === 0 ? { kind: command } : undefined;
  if (command === 'import') {
    const file = parseOptions(rest, ['file'])?.get('file');
    return file === undefined ? undefined : { kind: 'import', file };
  }
  return undefined;
}

function isOwnerOption(arg: string): boolean {
  return arg.startsWith(ownerPrefix);
}

export function parseCommand(args: readonly string[]): LiveCommand | undefined {
  const owners = args.filter(isOwnerOption);
  const command = parseBareCommand(args.filter((arg) => !isOwnerOption(arg)));
  const [option] = owners;
  if (command === undefined || owners.length > 1) return undefined;
  if (option === undefined) return command;
  const owner = normalizeUsername(option.slice(ownerPrefix.length));
  return owner === undefined ? undefined : { ...command, owner };
}

export function checkWindow(from: string, to: string, now: Date): boolean {
  if (!isIngDate(from) || !isIngDate(to) || from > to) return false;
  const today = accountDay(now);
  return to < today && from >= earliestLookbackDay(today, windowDays);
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

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function parseAccountList(list: string): readonly IngAccount[] | 'accountsInvalid' {
  const entries = list.split(',');
  if (entries.length > maxAccountsPerLogin) return 'accountsInvalid';
  const accounts = entries.map(parseEntry);
  if (!accounts.every((account) => account !== undefined)) return 'accountsInvalid';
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

function parseDepotEntry(text: string): IngDepot | undefined {
  const parts = text.split('=').map((part) => part.trim());
  const [depotKey, depotNumber] = parts;
  if (parts.length !== 2 || depotKey === undefined || depotNumber === undefined) return undefined;
  return isConfiguredKey(depotKey) && /^\d{1,10}$/.test(depotNumber) ? { depotKey, depotNumber } : undefined;
}

function readDepots(
  env: Readonly<Record<string, string | undefined>>,
  accounts: readonly IngAccount[],
  options: ConfigOptions,
): readonly IngDepot[] | ConfigProblem {
  const list = env.FINANCE_TRACKER_DEPOTS;
  if (!list) return options.requireDepots ? 'depotsMissing' : [];
  const entries = list.split(',');
  if (entries.length > maxDepotsPerLogin) return 'depotsInvalid';
  const depots = entries.map(parseDepotEntry);
  if (!depots.every((depot) => depot !== undefined)) return 'depotsInvalid';
  const names = [...accounts.map((account) => account.accountKey), ...depots.map((depot) => depot.depotKey)];
  if (!unique(names) || !unique(depots.map((depot) => depot.depotNumber.padStart(10, '0')))) return 'depotsInvalid';
  return depots;
}

export function readLiveConfig(env: Readonly<Record<string, string | undefined>>, options: ConfigOptions): LiveScope | ConfigProblem {
  const accounts = readAccounts(env, options);
  if (typeof accounts === 'string') return accounts;
  const depots = readDepots(env, accounts, options);
  if (typeof depots === 'string') return depots;
  const invalid = env.FINANCE_TRACKER_ACCOUNTS ? 'accountsInvalid' : 'ibanInvalid';
  if (!accounts.every(isValidIngAccount)) return invalid;
  return { accounts, depots };
}
