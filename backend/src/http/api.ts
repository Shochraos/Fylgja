import { Hono } from 'hono';
import { createAccountImportRoutes } from './account-import-routes';
import { createAccountReadRoutes } from './account-read-routes';
import { createAdminSettingsRoutes } from './admin-settings-routes';
import { createAdminUserRoutes } from './admin-user-routes';
import type { ApiEnv } from './api-env';
import type { AppContext } from './app-context';
import { createAuthRoutes } from './auth-routes';
import { createBankLoginRoutes } from './bank-login-routes';
import { createCategoryRoutes } from './category-routes';
import { createCategorySortingRoutes } from './category-sorting-routes';
import { createDepotReadRoutes } from './depot-read-routes';
import { createExportRoutes } from './export-routes';
import { createForecastModelRoutes } from './forecast-model-routes';
import { createForecastReadRoutes } from './forecast-routes';
import { createForecastSettingsRoutes } from './forecast-settings-routes';
import { createGoalRoutes } from './goal-routes';
import { createHealthRoutes } from './health-routes';
import { createManualAccountRoutes } from './manual-account-routes';
import { createManualBankRoutes } from './manual-bank-routes';
import { createManualEntryRoutes } from './manual-entry-routes';
import { createCashBalanceRoutes, createNetWorthRoutes, createOverviewRoutes } from './net-worth-routes';
import { createOidcRoutes } from './oidc-routes';
import { createPreferenceRoutes } from './preference-routes';
import { createProfileRoutes } from './profile-routes';
import { createRecurringChoiceRoutes } from './recurring-choice-routes';
import { createSetupRoutes } from './setup-routes';
import { createShareRoutes } from './share-routes';
import { createSpendingRoutes } from './spending-routes';
import { createTrackedAccountRoutes, createTrackedDepotRoutes } from './tracked-item-routes';
import { createTransactionRoutes } from './transaction-routes';
import { createUserLookupRoutes } from './user-lookup-routes';

export function createApi(context: AppContext) {
  return new Hono<ApiEnv>()
    .basePath('/api')
    .route('/health', createHealthRoutes())
    .route('/setup', createSetupRoutes(context))
    .route('/auth', createAuthRoutes(context))
    .route('/auth/oidc', createOidcRoutes(context))
    .route('/admin/users', createAdminUserRoutes(context))
    .route('/admin/settings', createAdminSettingsRoutes(context))
    .route('/accounts', createAccountReadRoutes(context))
    .route('/accounts', createTrackedAccountRoutes(context))
    .route('/accounts', createShareRoutes(context, 'account'))
    .route('/accounts', createAccountImportRoutes(context))
    .route('/depots', createDepotReadRoutes(context))
    .route('/depots', createTrackedDepotRoutes(context))
    .route('/depots', createShareRoutes(context, 'depot'))
    .route('/bank-logins', createBankLoginRoutes(context))
    .route('/overview', createOverviewRoutes(context))
    .route('/net-worth', createNetWorthRoutes(context))
    .route('/cash-balance', createCashBalanceRoutes(context))
    .route('/categories/sorting', createCategorySortingRoutes(context))
    .route('/categories', createCategoryRoutes(context))
    .route('/manual-banks', createManualBankRoutes(context))
    .route('/manual-accounts', createManualAccountRoutes(context))
    .route('/manual-accounts', createManualEntryRoutes(context))
    .route('/manual-accounts', createShareRoutes(context, 'manualAccount'))
    .route('/users', createUserLookupRoutes(context))
    .route('/spending', createSpendingRoutes(context))
    .route('/transactions', createTransactionRoutes(context))
    .route('/profile', createProfileRoutes(context))
    .route('/preferences', createPreferenceRoutes(context))
    .route('/export', createExportRoutes(context))
    .route('/forecast', createForecastReadRoutes(context))
    .route('/forecast', createForecastSettingsRoutes(context))
    .route('/forecast/model', createForecastModelRoutes(context))
    .route('/forecast/recurring', createRecurringChoiceRoutes(context))
    .route('/goals', createGoalRoutes(context));
}

export type AppType = ReturnType<typeof createApi>;
