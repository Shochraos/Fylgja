import { accountReadRoutes } from './account-read-routes';
import { depotReadRoutes } from './depot-read-routes';
import { oidcRoutes } from './oidc-routes';
import type { RouteSpec } from './route-spec';

export function routeSpecs(): readonly RouteSpec[] {
  return [...oidcRoutes, ...accountReadRoutes, ...depotReadRoutes];
}
