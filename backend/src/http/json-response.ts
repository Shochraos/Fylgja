import { Hono } from 'hono';
import { fail } from './api-failure';
import type { ApiReason } from './api-reasons';
import { cacheControl } from './response-headers';
import { securityHeaders } from './security-headers';

export async function failure(reason: ApiReason): Promise<Response> {
  const answer = new Hono().use(securityHeaders).get('/', (c) => {
    c.header('Cache-Control', cacheControl);
    return fail(c, reason);
  });
  return answer.request('/');
}
