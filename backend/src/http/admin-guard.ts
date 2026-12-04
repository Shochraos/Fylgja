import { createMiddleware } from 'hono/factory';
import type { SignedInEnv } from './api-env';
import { fail } from './api-failure';
import { signedInFailures } from './session-guard';

export const adminFailures = [...signedInFailures, 'adminRequired'] as const;

export const adminGuard = createMiddleware<SignedInEnv>(async (c, next) => {
  if (!c.var.user.isAdmin) return fail(c, 'adminRequired');
  await next();
});
