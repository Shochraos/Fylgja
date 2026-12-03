import type { BankAccount, FinTSTransport } from 'lib-fints';
import { Dialog, FinTSClient, FinTSConfig } from 'lib-fints';
import {
  accountDay,
  daysBefore,
  failureDetail,
  failureReason,
  isIngDate,
  isRecord,
  isUnknownArray,
  requireValid,
  ValidationError,
} from './checks';
import { failureSource, frameSummary, type StageSource } from './failure-stage';
import { type AccountLabels, ibansBeforeDiscovery, type ListedIbans, labelAccounts } from './ing-account-labels';
import {
  ingBankCode,
  matchesNational,
  matchesStatementIdentity,
  matchesSupportedAccount,
  type SelectedAccount,
  sameAccountNumber,
  summarizeAccount,
} from './ing-account-match';
import {
  awaitsSepaDiscovery,
  bankPermission,
  checkedBankParameters,
  getReadOrders,
  listingAwaitsSepaDiscovery,
} from './ing-bank-parameters';
import {
  type AccountRead,
  createCheckedTransport,
  type ExchangeContext,
  type ReadPhase,
  startAccountRead,
  verifySepaRows,
} from './ing-checked-exchange';
import { type Diagnostics, report } from './ing-diagnostic-events';
import { validateLoginProfile } from './ing-profile';
import { isValidSystemId, restoredSystemId, type SessionOwner, sessionToken } from './ing-session-token';
import { ingCamtFormat, reconcileIngStatements } from './ing-statements';
import { ingFinTsUrl } from './ing-transport';
import { trackLibraryCalls } from './library-calls';
import type { FailureReason, ReadResult, ReadWindow } from './types';

export interface IngAccount {
  readonly accountKey: string;
  readonly iban: string;
}

export interface IngLoginProfile {
  readonly productId: string;
  readonly userId: string;
  readonly pin: string;
  readonly accounts: readonly IngAccount[];
}

type LoginFailure = Exclude<ReadResult, { kind: 'complete' } | { kind: 'incomplete' }>;

export type AccountListResult =
  | { readonly kind: 'listed'; readonly session: string; readonly accounts: readonly AccountLabels[] }
  | LoginFailure;

export interface IngConnection {
  readAccount(accountKey: string, window: ReadWindow, previousSession?: string): Promise<ReadResult>;
  listAccounts(previousSession?: string): Promise<AccountListResult>;
  session(): string | undefined;
}

interface Login {
  readonly config: FinTSConfig;
  readonly client: FinTSClient;
  readonly systemId: string;
  readonly startingSession: string | undefined;
  readonly listed: ListedIbans;
  discovered: boolean;
}

interface CallProgress {
  inLogin: boolean;
}

type DiscoveryRule = 'read' | 'list';

function copiedProfile(input: IngLoginProfile): IngLoginProfile | undefined {
  try {
    const { productId, userId, pin, accounts } = input;
    const copied = isUnknownArray(accounts) ? accounts.map(({ accountKey, iban }) => ({ accountKey, iban })) : accounts;
    return { productId, userId, pin, accounts: copied };
  } catch {
    return undefined;
  }
}

function copiedWindow(input: unknown): ReadWindow {
  try {
    requireValid(isRecord(input), 'invalidWindow');
    const { accountKey, from, to } = input;
    requireValid(typeof accountKey === 'string' && typeof from === 'string' && typeof to === 'string', 'invalidWindow');
    return { accountKey, from, to };
  } catch {
    throw new ValidationError('invalidWindow');
  }
}

function validateWindow({ accountKey, from, to }: ReadWindow, expectedKey: string, today: string) {
  requireValid(accountKey === expectedKey, 'invalidWindow');
  requireValid(isIngDate(from) && isIngDate(to), 'invalidWindow');
  requireValid(from <= to && to < today, 'invalidWindow');
  requireValid(from >= daysBefore(today, 90), 'lookbackExceeded');
}

function checkSdkSuccess(value: unknown, reason: FailureReason): asserts value is Record<string, unknown> {
  requireValid(isRecord(value), reason);
  requireValid(value.requiresTan !== true, 'approvalRequired');
  requireValid(value.success === true && value.requiresTan === false, reason);
}

function loginScopedResult(reason: FailureReason): LoginFailure {
  if (reason === 'approvalRequired') return { kind: 'actionRequired', reason };
  if (reason === 'loginRejected' || reason === 'initializationRefused' || reason === 'loginReplyUnreadable') {
    return { kind: 'failed', authRejected: true, reason };
  }
  return { kind: 'failed', authRejected: false, reason };
}

export function createIngConnection(
  inputProfile: IngLoginProfile,
  exchange: FinTSTransport,
  clock: () => Date = () => new Date(),
  diagnostics?: Diagnostics,
): IngConnection {
  const profile = copiedProfile(inputProfile);
  const context: ExchangeContext = {
    config: undefined,
    read: undefined,
    calls: trackLibraryCalls(),
    budget: 0,
    index: 0,
    failure: undefined,
    discoveries: [],
  };
  const transport = createCheckedTransport(exchange, context, clock, diagnostics);
  let setupPhase: 'synchronization' | 'discovery' = 'synchronization';
  let login: Login | undefined;
  let loginFailure: LoginFailure | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const owner = (): SessionOwner => {
    requireValid(profile, 'invalidProfile');
    return { loginKey: ingBankCode, userId: profile.userId, productId: profile.productId };
  };

  const checkedProfile = (): IngLoginProfile => {
    requireValid(profile, 'invalidProfile');
    validateLoginProfile(profile);
    return profile;
  };

  const checkSession = (previousSession: unknown) => {
    if (!login) {
      restoredSystemId(owner(), previousSession);
      return;
    }
    const current = sessionToken(owner(), login.systemId);
    requireValid(previousSession === login.startingSession || previousSession === current, 'invalidSession');
  };

  const synchronize = async (previousSession: string | undefined, progress: CallProgress): Promise<Login> => {
    const { productId, userId, pin } = checkedProfile();
    const { viaLibrary } = context.calls;
    const restored = restoredSystemId(owner(), previousSession);
    progress.inLogin = true;
    const config = await viaLibrary(() => FinTSConfig.forFirstTimeUse(productId, '1', ingFinTsUrl, ingBankCode, userId, pin));
    context.config = config;
    config.bankingInformation.systemId = restored;
    const client = await viaLibrary(() => new FinTSClient(config, transport));
    const sync: unknown = await viaLibrary(() => client.synchronize());
    checkSdkSuccess(sync, 'unexpectedBankAnswer');
    const bpd = checkedBankParameters(config);
    const { systemId } = config.bankingInformation;
    requireValid(isValidSystemId(systemId) && (restored === '0' || restored === systemId), 'invalidSession');
    bpd.url = ingFinTsUrl;
    return { config, client, systemId, startingSession: previousSession, listed: ibansBeforeDiscovery(config), discovered: false };
  };

  const needsDiscovery = (current: Login, rule: DiscoveryRule): boolean => {
    const { sdk } = context.calls;
    if (current.discovered) return false;
    if (rule === 'list') return listingAwaitsSepaDiscovery(current.config, sdk);
    if (
      !awaitsSepaDiscovery(
        current.config,
        checkedProfile().accounts.map((account) => account.iban),
        sdk,
      )
    )
      return false;
    const permission = bankPermission(current.config, 'HKSPA', sdk);
    requireValid(permission, 'accountNotFound');
    requireValid(!permission.tanRequired, 'approvalRequired');
    return true;
  };

  const discover = async (current: Login, rule: DiscoveryRule, progress: CallProgress) => {
    progress.inLogin = true;
    if (!needsDiscovery(current, rule)) return;
    const { config, systemId } = current;
    setupPhase = 'discovery';
    current.discovered = true;
    const discovery = await context.calls.viaLibrary(() => new Dialog(config, false, transport).start());
    requireValid(discovery.has('HKSPA'), 'accountNotFound');
    checkSdkSuccess(discovery.get('HKSPA'), 'unexpectedBankAnswer');
    checkSdkSuccess(discovery.get('HKEND'), 'unexpectedBankAnswer');
    checkedBankParameters(config).url = ingFinTsUrl;
    requireValid(config.bankingInformation.systemId === systemId, 'invalidSession');
  };

  const loggedIn = async (previousSession: string | undefined, rule: DiscoveryRule, progress: CallProgress): Promise<Login> => {
    login ??= await synchronize(previousSession, progress);
    await discover(login, rule, progress);
    progress.inLogin = false;
    return login;
  };

  const selectAccount = (current: Login, iban: string): { sdkAccount: BankAccount; selected: SelectedAccount } => {
    const { config } = current;
    const { sdk } = context.calls;
    const accounts = config.bankingInformation.upd?.bankAccounts;
    requireValid(isUnknownArray(accounts), 'accountNotFound');
    const matches = accounts.filter((candidate) => isRecord(candidate) && candidate.iban === iban);
    const sdkAccount = matches[0];
    requireValid(matches.length === 1 && sdkAccount && sameAccountNumber(sdkAccount.accountNumber, iban.slice(-10)), 'accountNotFound');
    const subAccountId: unknown = sdkAccount.subAccountId;
    requireValid(subAccountId === undefined || typeof subAccountId === 'string', 'replyMalformed');
    const selected: SelectedAccount = { iban, accountNumber: sdkAccount.accountNumber, subAccountId };
    requireValid(accounts.filter((candidate) => matchesNational(candidate, selected)).length === 1, 'accountNotFound');
    report(diagnostics, () => summarizeAccount(sdkAccount, selected, config, sdk));
    requireValid(matchesSupportedAccount(sdkAccount, selected, config, sdk), 'accountNotSupported');
    return { sdkAccount, selected };
  };

  const readStatementAndBalance = async (current: Login, window: ReadWindow, iban: string, today: string): Promise<ReadResult> => {
    const { config, client, systemId } = current;
    const { sdk, viaLibrary } = context.calls;
    const { from, to } = window;
    const { sdkAccount, selected } = selectAccount(current, iban);
    const read: AccountRead = startAccountRead(selected, from, to);
    context.read = read;
    for (const reply of context.discoveries) verifySepaRows(reply, config, selected, sdk);
    const orders = getReadOrders(config, sdkAccount, today, from, sdk);
    requireValid(!orders.tanRequired, 'approvalRequired');
    if (orders.statementOrder === 'HKCAZ') {
      const capabilities = checkedBankParameters(config).allowedTransactions.find((transaction) => transaction.transId === 'HKCAZ');
      requireValid(capabilities && isRecord(capabilities.params), 'ordersUnavailable');
      capabilities.params = { ...capabilities.params, supportedCamtFormats: [ingCamtFormat] };
    }
    read.phase = 'statement';
    const format = orders.statementOrder;
    read.statementOrder = format;
    const statement: unknown = await viaLibrary(() =>
      client.getAccountStatements(sdkAccount, new Date(from), new Date(to), format === 'HKCAZ'),
    );
    checkSdkSuccess(statement, 'unexpectedBankAnswer');
    requireValid(read.statementFinished && !read.continuationMark && read.statementParts > 0, 'statementSequenceBroken');
    requireValid(isUnknownArray(statement.statements) && statement.statements.length >= read.statementParts, 'statementSequenceBroken');
    const bookings = reconcileIngStatements(statement.statements, format, window, (identity) =>
      matchesStatementIdentity(identity, selected, format),
    );
    read.phase = 'balance';
    const result: unknown = await viaLibrary(() => client.getAccountBalance(sdkAccount));
    checkSdkSuccess(result, 'unexpectedBankAnswer');
    requireValid(isRecord(result.balance) && read.balance, 'balanceInvalid');
    requireValid(config.bankingInformation.systemId === systemId, 'invalidSession');
    return { kind: 'complete', bookings, balance: read.balance, session: sessionToken(owner(), systemId) };
  };

  const reportFailure = (error: unknown, phase: ReadPhase, reason: FailureReason) => {
    const failure = context.failure;
    const detail = failure ? failure.detail : failureDetail(error);
    if (detail) report(diagnostics, () => Object.freeze({ kind: 'failure', reason, detail }));
    if (reason !== 'unexpectedError') return;
    const stage = phase === 'setup' ? setupPhase : phase;
    const traced: { source?: StageSource } = {};
    report(diagnostics, () => {
      const source = failure ? failure.origin : failureSource(error, context.calls.thrownByLibrary(error) ? 'library' : 'reader');
      traced.source = source;
      return Object.freeze({ kind: 'stage', phase: stage, source });
    });
    if (traced.source === 'mt940Frame') report(diagnostics, () => frameSummary(error));
  };

  const failedCall = (error: unknown, progress: CallProgress): ReadResult => {
    const phase = context.read?.phase ?? 'setup';
    const reason = context.failure?.reason ?? failureReason(error);
    reportFailure(error, phase, reason);
    const result = loginScopedResult(reason);
    if (phase === 'statement' && result.kind === 'failed' && !result.authRejected) return { kind: 'incomplete', reason };
    if (progress.inLogin || (result.kind === 'failed' && result.authRejected)) loginFailure = result;
    return result;
  };

  const serialized = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work);
    queue = run.catch(() => undefined);
    return run;
  };

  const guarded = <T>(
    work: (progress: CallProgress) => Promise<T>,
    failed: (result: LoginFailure) => T,
    readFailure: (result: ReadResult) => T,
  ) =>
    serialized(async () => {
      context.calls = trackLibraryCalls();
      context.budget = 0;
      context.failure = undefined;
      context.read = undefined;
      const progress: CallProgress = { inLogin: false };
      try {
        checkedProfile();
        if (loginFailure) return failed(loginFailure);
        return await work(progress);
      } catch (error) {
        return readFailure(failedCall(error, progress));
      } finally {
        context.read = undefined;
      }
    });

  const readAccount = (accountKey: string, inputWindow: ReadWindow, previousSession?: string): Promise<ReadResult> =>
    guarded<ReadResult>(
      async (progress) => {
        const configured = checkedProfile().accounts.find((account) => account.accountKey === accountKey);
        requireValid(configured, 'invalidWindow');
        const window = copiedWindow(inputWindow);
        const today = accountDay(clock());
        validateWindow(window, configured.accountKey, today);
        checkSession(previousSession);
        const current = await loggedIn(previousSession, 'read', progress);
        return readStatementAndBalance(current, window, configured.iban, today);
      },
      (result) => result,
      (result) => result,
    );

  const listAccounts = (previousSession?: string): Promise<AccountListResult> =>
    guarded<AccountListResult>(
      async (progress) => {
        const { accounts } = checkedProfile();
        checkSession(previousSession);
        const current = await loggedIn(previousSession, 'list', progress);
        const labels = labelAccounts(current.config, accounts, current.listed, context.calls.sdk);
        return { kind: 'listed', session: sessionToken(owner(), current.systemId), accounts: labels };
      },
      (result) => result,
      (result) => (result.kind === 'complete' || result.kind === 'incomplete' ? loginScopedResult('unexpectedError') : result),
    );

  const session = (): string | undefined => {
    if (!login || !profile) return undefined;
    try {
      return sessionToken(owner(), login.systemId);
    } catch {
      return undefined;
    }
  };

  return { readAccount, listAccounts, session };
}
