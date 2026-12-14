import type { FinTSTransport } from 'lib-fints';
import { Dialog, FinTSClient, FinTSConfig } from 'lib-fints';
import type { ListedEntry } from '../listed-entry';
import { earliestLookbackDay } from '../lookback-limit';
import { accountDay, failureReason, isIngDate, isRecord, isUnknownArray, requireValid, ValidationError } from './checks';
import { isStatementParseFailure } from './failure-stage';
import { type AccountLabels, ibansBeforeDiscovery, type ListedIbans } from './ing-account-labels';
import { ingBankCode } from './ing-account-match';
import { checkSdkSuccess, type LoggedInBank, readAccountOver } from './ing-account-read';
import { awaitsSepaDiscovery, bankPermission, checkedBankParameters, listingAwaitsSepaDiscovery } from './ing-bank-parameters';
import { createCheckedTransport, type ExchangeContext } from './ing-checked-exchange';
import { readDepotOver } from './ing-depot-read';
import type { Diagnostics } from './ing-diagnostic-events';
import { listEntries } from './ing-listed-entries';
import { type IngLoginProfile, validateLoginProfile } from './ing-profile';
import { haltsConnection, type LoginFailure, loginScopedResult, readResult, reportFailure, type SetupPhase } from './ing-read-result';
import { isValidSystemId, restoredSystemId, type SessionOwner, sessionToken } from './ing-session-token';
import { ingFinTsUrl } from './ing-transport';
import { trackLibraryCalls } from './library-calls';
import type { DepotReadResult, ReadResult, ReadWindow } from './types';

export type { IngAccount, IngDepot, IngLoginProfile } from './ing-profile';

export type AccountListResult =
  | { readonly kind: 'listed'; readonly session: string; readonly accounts: readonly ListedEntry<AccountLabels>[] }
  | LoginFailure;

export interface IngConnection {
  readAccount(accountKey: string, window: ReadWindow, previousSession?: string): Promise<ReadResult>;
  readDepot(depotKey: string, previousSession?: string): Promise<DepotReadResult>;
  listAccounts(previousSession?: string): Promise<AccountListResult>;
  session(): string | undefined;
}

interface Login extends LoggedInBank {
  readonly startingSession: string | undefined;
  readonly listed: ListedIbans;
  discovered: boolean;
}

interface CallProgress {
  inLogin: boolean;
}

type DiscoveryRule = 'read' | 'list' | 'depot';

function copiedProfile(input: IngLoginProfile): IngLoginProfile | undefined {
  try {
    const { productId, userId, pin, accounts, depots } = input;
    const copied = isUnknownArray(accounts) ? accounts.map(({ accountKey, iban }) => ({ accountKey, iban })) : accounts;
    if (depots === undefined) return { productId, userId, pin, accounts: copied };
    const copiedDepots = isUnknownArray(depots) ? depots.map(({ depotKey, depotNumber }) => ({ depotKey, depotNumber })) : depots;
    return { productId, userId, pin, accounts: copied, depots: copiedDepots };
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
  requireValid(from >= earliestLookbackDay(today, 90), 'lookbackExceeded');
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
    depot: undefined,
    calls: trackLibraryCalls(),
    budget: 0,
    index: 0,
    failure: undefined,
    discoveries: [],
  };
  const transport = createCheckedTransport(exchange, context, clock, diagnostics);
  let setupPhase: SetupPhase = 'synchronization';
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
    if (current.discovered || rule === 'depot') return false;
    if (rule === 'list') return listingAwaitsSepaDiscovery(current.config, sdk);
    const ibans = checkedProfile().accounts.map((account) => account.iban);
    if (!awaitsSepaDiscovery(current.config, ibans, sdk)) return false;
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

  const failedCall = (error: unknown, progress: CallProgress): ReadResult => {
    const phase = context.depot?.phase ?? context.read?.phase ?? 'setup';
    const { thrownByLibrary } = context.calls;
    const unreadable = phase === 'statement' && thrownByLibrary(error) && isStatementParseFailure(error);
    const reason = context.failure?.reason ?? (unreadable ? 'statementUnreadable' : failureReason(error));
    reportFailure(diagnostics, { error, reason, phase, setupPhase, exchangeFailure: context.failure, thrownByLibrary });
    const result = readResult(reason, phase);
    if (result.kind !== 'incomplete' && result.kind !== 'complete' && (progress.inLogin || haltsConnection(result))) {
      loginFailure = result;
    }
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
      context.depot = undefined;
      const progress: CallProgress = { inLogin: false };
      try {
        checkedProfile();
        if (loginFailure) return failed(loginFailure);
        return await work(progress);
      } catch (error) {
        return readFailure(failedCall(error, progress));
      } finally {
        context.read = undefined;
        context.depot = undefined;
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
        const session = sessionToken(owner(), current.systemId);
        return readAccountOver(current, context, { window, iban: configured.iban, today, session }, diagnostics);
      },
      (result) => result,
      (result) => result,
    );

  const readDepot = (depotKey: string, previousSession?: string): Promise<DepotReadResult> =>
    guarded<DepotReadResult>(
      async (progress) => {
        const configured = checkedProfile().depots?.find((depot) => depot.depotKey === depotKey);
        requireValid(configured, 'invalidWindow');
        const today = accountDay(clock());
        checkSession(previousSession);
        const current = await loggedIn(previousSession, 'depot', progress);
        const session = sessionToken(owner(), current.systemId);
        return readDepotOver(current, context, { depotNumber: configured.depotNumber, today, session }, diagnostics);
      },
      (result) => result,
      (result) => (result.kind === 'complete' ? loginScopedResult('unexpectedError') : result),
    );

  const listAccounts = (previousSession?: string): Promise<AccountListResult> =>
    guarded<AccountListResult>(
      async (progress) => {
        const { accounts, depots = [] } = checkedProfile();
        checkSession(previousSession);
        const current = await loggedIn(previousSession, 'list', progress);
        const entries = listEntries(current.config, { accounts, depots }, current.listed, context.discoveries, context.calls.sdk);
        return { kind: 'listed', session: sessionToken(owner(), current.systemId), accounts: entries };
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

  return { readAccount, readDepot, listAccounts, session };
}
