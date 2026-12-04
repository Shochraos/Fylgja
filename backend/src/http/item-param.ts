import { validator } from 'hono-openapi';
import type { z } from 'zod';
import { fail } from './api-failure';

export function notFoundParam<S extends z.ZodType>(schema: S) {
  return validator('param', schema, (result, c) => (result.success ? undefined : fail(c, 'notFound')));
}
