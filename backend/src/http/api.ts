import { Hono } from 'hono';
import { createAccountReadRoutes } from './account-read-routes';
import { createAdminSettingsRoutes } from './admin-settings-routes';
import { createAdminUserRoutes } from './admin-user-routes';
import type { ApiEnv } from './api-env';
import type { AppContext } from './app-context';
import { createAuthRoutes } from './auth-routes';
import { createBankLoginRoutes } from './bank-login-routes';
import { createDepotReadRoutes } from './depot-read-routes';
import { createHealthRoutes } from './health-routes';
import { createOidcRoutes } from './oidc-routes';
import { createSetupRoutes } from './setup-routes';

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
    .route('/depots', createDepotReadRoutes(context))
    .route('/bank-logins', createBankLoginRoutes(context));
}

export type AppType = ReturnType<typeof createApi>;
