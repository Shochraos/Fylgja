import { jsonResponse } from './json-response';
import type { RouteSpec } from './route-spec';

export const healthRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/health', access: 'public', handler: async () => jsonResponse({ ok: true }) },
];
