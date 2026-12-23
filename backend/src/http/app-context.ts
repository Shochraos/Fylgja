import type { FinTSTransport } from 'lib-fints';
import type { AccessStore } from '../access/item-access';
import type { IdentityStore, OidcFlowStore, SessionStore, SettingsStore, SetupStore, UserAdminStore, UserStore } from '../auth/auth-store';
import { HashingSlots } from '../auth/hashing-slots';
import { OidcClient } from '../auth/oidc-client';
import { SignInThrottle } from '../auth/sign-in-throttle';
import { createIngTransport } from '../banking/fints/ing-transport';
import { ConfigSettingsStore } from '../config/config-settings-store';
import type { ConfigStore } from '../config/config-store';
import { type BalanceModel, pythonBalanceModel } from '../ml/balance-model';
import { type CategoryModel, pythonCategoryModel } from '../ml/category-model';
import { type GoalModel, pythonGoalModel } from '../ml/goal-model';
import { RunQueue } from '../ml/run-queue';
import type { Database } from '../storage/database';
import { PostgresAccessStore } from '../storage/postgres-access';
import { PostgresAccountReads } from '../storage/postgres-account-reads';
import { PostgresBalanceForecasts } from '../storage/postgres-balance-forecasts';
import { PostgresBankCredentials } from '../storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../storage/postgres-bank-logins';
import { PostgresBookingExport } from '../storage/postgres-booking-export';
import { PostgresCategories } from '../storage/postgres-categories';
import { PostgresDepotReads } from '../storage/postgres-depot-reads';
import { PostgresForecastReads } from '../storage/postgres-forecast-reads';
import { PostgresForecastSettings } from '../storage/postgres-forecast-settings';
import { PostgresGoalReads } from '../storage/postgres-goal-reads';
import { PostgresGoalRule } from '../storage/postgres-goal-rule';
import { PostgresGoalTaggingReads } from '../storage/postgres-goal-tagging-reads';
import { PostgresGoalTaggingWrites } from '../storage/postgres-goal-tagging-writes';
import { PostgresGoalTags } from '../storage/postgres-goal-tags';
import { PostgresGoals } from '../storage/postgres-goals';
import { PostgresIdentityStore } from '../storage/postgres-identities';
import { PostgresLayoutItems } from '../storage/postgres-layout-items';
import { PostgresLoginRuns } from '../storage/postgres-login-runs';
import { PostgresManualAccounts } from '../storage/postgres-manual-accounts';
import { PostgresManualBanks } from '../storage/postgres-manual-banks';
import { PostgresManualEntries } from '../storage/postgres-manual-entries';
import { PostgresManualReads } from '../storage/postgres-manual-reads';
import { PostgresNetWorthReads } from '../storage/postgres-net-worth-reads';
import { PostgresOidcFlowStore } from '../storage/postgres-oidc-flows';
import { PostgresReadableAccounts } from '../storage/postgres-readable-accounts';
import { PostgresRecurringChoices } from '../storage/postgres-recurring-choices';
import { PostgresSessionStore } from '../storage/postgres-sessions';
import { PostgresSetupStore } from '../storage/postgres-setup';
import { PostgresShares } from '../storage/postgres-shares';
import { PostgresSortingReads } from '../storage/postgres-sorting-reads';
import { PostgresSortingWrites } from '../storage/postgres-sorting-writes';
import { PostgresSpendingReads } from '../storage/postgres-spending-reads';
import { PostgresTransactionReads } from '../storage/postgres-transaction-reads';
import { PostgresUserAdminStore } from '../storage/postgres-user-admin';
import { PostgresUserLookup } from '../storage/postgres-user-lookup';
import { PostgresUserPhotos } from '../storage/postgres-user-photos';
import { PostgresUserPreferences } from '../storage/postgres-user-preferences';
import { PostgresUserStore } from '../storage/postgres-users';
import { PostgresViewOptions } from '../storage/postgres-view-options';
import { tagSortAndForecast } from '../sync-jobs/after-sync';
import { BalanceForecaster } from '../sync-jobs/balance-forecaster';
import { CategorySorter } from '../sync-jobs/category-sorter';
import { GoalTagger } from '../sync-jobs/goal-tagger';
import { runLoginJob } from '../sync-jobs/login-job';
import { LoginRunner } from '../sync-jobs/login-runner';
import { maxConcurrentRuns } from '../sync-jobs/run-capacity';
import type { ServerSettings } from './server-settings';

export interface AppContext {
  readonly db: Database;
  readonly sessionKey: CryptoKey;
  readonly settings: ServerSettings;
  readonly config: ConfigStore;
  readonly clock: () => Date;
  readonly users: UserStore;
  readonly sessions: SessionStore;
  readonly setup: SetupStore;
  readonly appSettings: SettingsStore;
  readonly throttle: SignInThrottle;
  readonly hashing: HashingSlots;
  readonly userAdmin: UserAdminStore;
  readonly access: AccessStore;
  readonly accountReads: PostgresAccountReads;
  readonly depotReads: PostgresDepotReads;
  readonly netWorthReads: PostgresNetWorthReads;
  readonly manualReads: PostgresManualReads;
  readonly manualBanks: PostgresManualBanks;
  readonly manualAccounts: PostgresManualAccounts;
  readonly manualEntries: PostgresManualEntries;
  readonly categories: PostgresCategories;
  readonly sortingReads: PostgresSortingReads;
  readonly sortingWrites: PostgresSortingWrites;
  readonly sorter: CategorySorter;
  readonly forecastSettings: PostgresForecastSettings;
  readonly forecastReads: PostgresForecastReads;
  readonly balanceForecasts: PostgresBalanceForecasts;
  readonly recurringChoices: PostgresRecurringChoices;
  readonly forecaster: BalanceForecaster;
  /** Whether the model forecasts the cash: an admin has it switched on, and the server has a Python for it. */
  readonly forecastModelEnabled: () => boolean;
  /** Everything that starts Python, one after another. */
  readonly modelRuns: RunQueue;
  readonly goals: PostgresGoals;
  readonly goalReads: PostgresGoalReads;
  readonly goalTags: PostgresGoalTags;
  readonly goalRule: PostgresGoalRule;
  readonly goalTaggingReads: PostgresGoalTaggingReads;
  readonly goalTaggingWrites: PostgresGoalTaggingWrites;
  readonly goalTagger: GoalTagger;
  readonly spendingReads: PostgresSpendingReads;
  readonly transactionReads: PostgresTransactionReads;
  readonly shares: PostgresShares;
  readonly userLookup: PostgresUserLookup;
  readonly preferences: PostgresUserPreferences;
  readonly viewOptions: PostgresViewOptions;
  readonly photos: PostgresUserPhotos;
  readonly bookingExport: PostgresBookingExport;
  readonly readableAccounts: PostgresReadableAccounts;
  readonly layoutItems: PostgresLayoutItems;
  readonly flows: OidcFlowStore;
  readonly identities: IdentityStore;
  readonly oidc: OidcClient;
  readonly bankCredentials: PostgresBankCredentials;
  readonly bankLogins: PostgresBankLogins;
  readonly loginRuns: PostgresLoginRuns;
  readonly bankTransport: () => FinTSTransport;
  readonly runner: LoginRunner;
}

export interface AppContextOptions {
  readonly debug?: (block: string) => void;
  /** Writes one line to standard error. */
  readonly log?: (line: string) => void;
  /** Answers instead of the Python interpreter of the settings, as `goalModel` and `balanceModel` do. */
  readonly categoryModel?: CategoryModel;
  readonly goalModel?: GoalModel;
  readonly balanceModel?: BalanceModel;
  /** How long a sync waits for its goal tags and its sorting. */
  readonly modelWaitMs?: number;
}

function standardError(line: string): void {
  process.stderr.write(`${line}\n`);
}

function productionTransport(): FinTSTransport {
  return createIngTransport();
}

export function createAppContext(
  db: Database,
  settings: ServerSettings,
  config: ConfigStore,
  clock: () => Date,
  oidc: OidcClient = new OidcClient(),
  bankTransport: () => FinTSTransport = productionTransport,
  options: AppContextOptions = {},
): AppContext {
  const bankCredentials = new PostgresBankCredentials(db, settings.sessionKey);
  const loginRuns = new PostgresLoginRuns(db);
  const goalRule = new PostgresGoalRule(db);
  const sortingReads = new PostgresSortingReads(db);
  const sortingWrites = new PostgresSortingWrites(db);
  const log = options.log ?? standardError;
  const modelRuns = new RunQueue();
  const modelWait = options.modelWaitMs === undefined ? {} : { waitMs: options.modelWaitMs };
  const goalTaggingReads = new PostgresGoalTaggingReads(db);
  const goalTaggingWrites = new PostgresGoalTaggingWrites(db);
  const goalTagger = new GoalTagger({
    reads: goalTaggingReads,
    writes: goalTaggingWrites,
    rule: goalRule,
    model: options.goalModel ?? pythonGoalModel(settings.mlPython, { log }),
    queue: modelRuns,
    clock,
    log,
    ...modelWait,
  });
  const sorter = new CategorySorter({
    reads: sortingReads,
    writes: sortingWrites,
    model: options.categoryModel ?? pythonCategoryModel(settings.mlPython, { log }),
    queue: modelRuns,
    clock,
    log,
    ...modelWait,
  });
  const balanceForecasts = new PostgresBalanceForecasts(db);
  const balanceModel = options.balanceModel ?? pythonBalanceModel(settings.mlPython, { log });
  const forecastModelEnabled = () => balanceModel.available && config.current().forecastModel;
  const forecaster = new BalanceForecaster({
    store: balanceForecasts,
    model: balanceModel,
    queue: modelRuns,
    enabled: forecastModelEnabled,
    clock,
    log,
  });
  const jobDeps = {
    db,
    sessionKey: settings.sessionKey,
    credentials: bankCredentials,
    runs: loginRuns,
    productId: () => config.current().productId,
    transport: bankTransport,
    newestRun: () => sortingReads.newestRun(),
    afterSync: (loginId: string, afterRun: number | null) =>
      tagSortAndForecast({ goalRule, tagger: goalTagger, sorter, forecaster }, loginId, afterRun),
    clock,
    ...(options.debug === undefined ? {} : { debug: options.debug }),
  };
  return {
    db,
    sessionKey: settings.sessionKey,
    settings,
    config,
    clock,
    users: new PostgresUserStore(db),
    sessions: new PostgresSessionStore(db),
    setup: new PostgresSetupStore(db),
    appSettings: new ConfigSettingsStore(config),
    throttle: new SignInThrottle(() => clock().getTime()),
    hashing: new HashingSlots(),
    userAdmin: new PostgresUserAdminStore(db),
    access: new PostgresAccessStore(db),
    accountReads: new PostgresAccountReads(db),
    depotReads: new PostgresDepotReads(db),
    netWorthReads: new PostgresNetWorthReads(db),
    manualReads: new PostgresManualReads(db),
    manualBanks: new PostgresManualBanks(db),
    manualAccounts: new PostgresManualAccounts(db),
    manualEntries: new PostgresManualEntries(db),
    categories: new PostgresCategories(db),
    sortingReads,
    sortingWrites,
    sorter,
    forecastSettings: new PostgresForecastSettings(db),
    forecastReads: new PostgresForecastReads(db),
    balanceForecasts,
    forecaster,
    forecastModelEnabled,
    modelRuns,
    recurringChoices: new PostgresRecurringChoices(db),
    goals: new PostgresGoals(db),
    goalReads: new PostgresGoalReads(db),
    goalTags: new PostgresGoalTags(db),
    goalRule,
    goalTaggingReads,
    goalTaggingWrites,
    goalTagger,
    spendingReads: new PostgresSpendingReads(db),
    transactionReads: new PostgresTransactionReads(db),
    shares: new PostgresShares(db),
    userLookup: new PostgresUserLookup(db),
    preferences: new PostgresUserPreferences(db),
    viewOptions: new PostgresViewOptions(db),
    photos: new PostgresUserPhotos(db),
    bookingExport: new PostgresBookingExport(db),
    readableAccounts: new PostgresReadableAccounts(db),
    layoutItems: new PostgresLayoutItems(db),
    flows: new PostgresOidcFlowStore(db),
    identities: new PostgresIdentityStore(db),
    oidc,
    bankCredentials,
    bankLogins: new PostgresBankLogins(db, bankCredentials),
    loginRuns,
    bankTransport,
    runner: new LoginRunner((loginId, kind) => runLoginJob(jobDeps, loginId, kind), clock, maxConcurrentRuns),
  };
}
