import { healthRoutes } from './health-routes';
import type { RouteSpec } from './route-spec';

export function routeSpecs(): readonly RouteSpec[] {
  return [...healthRoutes];
}
