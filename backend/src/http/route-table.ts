import { accountReadRoutes } from './account-read-routes';
import { depotReadRoutes } from './depot-read-routes';
import type { RouteSpec } from './route-spec';

export function routeSpecs(): readonly RouteSpec[] {
  return [...accountReadRoutes, ...depotReadRoutes];
}
