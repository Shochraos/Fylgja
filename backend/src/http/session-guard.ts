import { createMiddleware } from 'hono/factory';
import type { SignedInEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { clearSessionCookie } from './cookies';
import { resolveSession } from './request-auth';

export const signedInFailures = ['signInRequired', 'passwordChangeRequired'] as const;

export interface SessionGuardOptions {
  readonly duringPasswordChange?: boolean;
  readonly clearsCookieWhenSignedOut?: boolean;
}

export function sessionGuard(context: AppContext, options: SessionGuardOptions = {}) {
  return createMiddleware<SignedInEnv>(async (c, next) => {
    const resolved = await resolveSession(context, c.req.raw);
    if (resolved === undefined) {
      if (options.clearsCookieWhenSignedOut === true) clearSessionCookie(c);
      return fail(c, 'signInRequired');
    }
    if (resolved.user.mustChangePassword && options.duringPasswordChange !== true) return fail(c, 'passwordChangeRequired');
    c.set('user', resolved.user);
    c.set('session', resolved.session);
    await next();
  });
}
