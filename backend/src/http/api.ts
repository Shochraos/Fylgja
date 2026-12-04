import { Hono } from 'hono';
import type { ApiEnv } from './api-env';
import type { AppContext } from './app-context';
import { createAuthRoutes } from './auth-routes';
import { createHealthRoutes } from './health-routes';
import { createSetupRoutes } from './setup-routes';

export function createApi(context: AppContext) {
  return new Hono<ApiEnv>()
    .basePath('/api')
    .route('/health', createHealthRoutes())
    .route('/setup', createSetupRoutes(context))
    .route('/auth', createAuthRoutes(context));
}

export type AppType = ReturnType<typeof createApi>;
