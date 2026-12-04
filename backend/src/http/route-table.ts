import { accountReadRoutes } from './account-read-routes';
import { adminSettingsRoutes } from './admin-settings-routes';
import { adminUserRoutes } from './admin-user-routes';
import { authRoutes } from './auth-routes';
import { depotReadRoutes } from './depot-read-routes';
import { healthRoutes } from './health-routes';
import { oidcRoutes } from './oidc-routes';
import type { RouteSpec } from './route-spec';
import { setupRoutes } from './setup-routes';

export function routeSpecs(): readonly RouteSpec[] {
  return [
    ...healthRoutes,
    ...setupRoutes,
    ...authRoutes,
    ...oidcRoutes,
    ...adminUserRoutes,
    ...adminSettingsRoutes,
    ...accountReadRoutes,
    ...depotReadRoutes,
  ];
}
