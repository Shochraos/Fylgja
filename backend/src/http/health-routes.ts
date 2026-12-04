import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { ApiEnv } from './api-env';
import { healthResponse } from './health-schemas';
import { describedJson } from './openapi-responses';

export function createHealthRoutes() {
  return new Hono<ApiEnv>().get(
    '/',
    describeRoute({
      summary: 'Report that the server is up',
      security: [],
      responses: { 200: describedJson('Server is up', healthResponse) },
    }),
    (c) => c.json({ ok: true as const }, 200),
  );
}
