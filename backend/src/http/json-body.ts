import { createMiddleware } from 'hono/factory';
import { validator } from 'hono-openapi';
import type { ZodType } from 'zod';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import { maxBodyBytes, readJsonBody } from './request-body';

export function limitedJsonObject(limit: number) {
  return createMiddleware<ApiEnv>(async (c, next) => {
    const body = await readJsonBody(c.req.raw, limit);
    if (typeof body === 'string') return fail(c, body);
    c.req.raw = new Request(c.req.raw, { body: JSON.stringify(body) });
    await next();
  });
}

export const jsonObject = limitedJsonObject(maxBodyBytes);

export function jsonBody<S extends ZodType>(schema: S) {
  return validator('json', schema, (result, c) => (result.success ? undefined : fail(c, 'invalidRequest')));
}
