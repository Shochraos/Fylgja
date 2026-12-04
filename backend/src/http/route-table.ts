import { authRoutes } from './auth-routes';
import { healthRoutes } from './health-routes';
import type { RouteSpec } from './route-spec';
import { setupRoutes } from './setup-routes';

export function routeSpecs(): readonly RouteSpec[] {
  return [...healthRoutes, ...setupRoutes, ...authRoutes];
}
