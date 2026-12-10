import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { AppSettings } from '../auth/auth-store';
import { signInLocally } from '../auth/local-sign-in';
import { openClientSecret } from '../auth/oidc-settings';
import { changePassword } from '../auth/password-change';
import { isRegistrationOpen, registerLocalUser } from '../auth/registration';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { authOptionsResponse, loginBody, meResponse, newUserBody, passwordBody, signedInResponse } from './auth-schemas';
import { clearSessionCookie } from './cookies';
import { hashingGuard } from './hashing-guard';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { rateLimitAddress } from './rate-limit-address';
import { sessionGuard } from './session-guard';
import { startNewUserSession, startSession } from './session-start';
import { userJson } from './user-json';
import { writeFailures, writeGuards } from './write-guards';

async function oidcOption(context: AppContext, settings: AppSettings): Promise<{ label: string } | null> {
  const { oidc } = settings;
  if (oidc === null || context.settings.publicUrl === undefined) return null;
  return (await openClientSecret(context.sessionKey, oidc)) === undefined ? null : { label: oidc.label };
}

export function createAuthRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context, { duringPasswordChange: true });
  const hashing = hashingGuard(context.hashing);
  return new Hono<ApiEnv>()
    .get(
      '/options',
      describeRoute({
        summary: 'List the sign-in options',
        security: [],
        responses: { 200: describedJson('Sign-in options', authOptionsResponse) },
      }),
      async (c) => {
        const settings = await context.appSettings.read();
        const registration = await isRegistrationOpen({ settings: context.appSettings, setup: context.setup });
        return c.json({ registration, oidc: await oidcOption(context, settings) }, 200);
      },
    )
    .post(
      '/login',
      describeRoute({
        summary: 'Sign in with username and password',
        requestBody: requiredJsonBody,
        security: [],
        responses: {
          200: describedJson('Signed in', signedInResponse),
          ...failureResponses(...writeFailures, 'credentialsRejected', 'accountDisabled', 'tooManyAttempts'),
        },
      }),
      writes,
      jsonObject,
      jsonBody(loginBody),
      hashing,
      async (c) => {
        const body = c.req.valid('json');
        const input = { username: body.username, password: body.password };
        const result = await signInLocally({ users: context.users, throttle: context.throttle }, input, rateLimitAddress(c.var.clientIp));
        if (typeof result === 'string') return fail(c, result);
        const verified = result.passwordHash;
        if (verified === null || !(await startSession(c, context, result, verified))) return fail(c, 'credentialsRejected');
        return c.json({ user: userJson(result) }, 200);
      },
    )
    .post(
      '/register',
      describeRoute({
        summary: 'Register a local member while registration is open',
        requestBody: requiredJsonBody,
        security: [],
        responses: {
          201: describedJson('Registered and signed in', signedInResponse),
          ...failureResponses(
            ...writeFailures,
            'usernameInvalid',
            'passwordInvalid',
            'displayNameInvalid',
            'registrationClosed',
            'usernameTaken',
            'tooManyAttempts',
          ),
        },
      }),
      writes,
      jsonObject,
      jsonBody(newUserBody),
      hashing,
      async (c) => {
        const body = c.req.valid('json');
        const input = { username: body.username, password: body.password, displayName: body.displayName };
        const result = await registerLocalUser(
          { users: context.users, settings: context.appSettings, setup: context.setup, now: context.clock() },
          input,
        );
        if (typeof result === 'string') return fail(c, result);
        await startNewUserSession(c, context, result);
        return c.json({ user: userJson(result) }, 201);
      },
    )
    .post(
      '/logout',
      describeRoute({
        summary: 'Sign out and end the current session',
        description: bodylessWrite,
        responses: { 204: { description: 'Signed out' }, ...failureResponses(...writeFailures, 'signInRequired') },
      }),
      writes,
      sessionGuard(context, { duringPasswordChange: true, clearsCookieWhenSignedOut: true }),
      async (c) => {
        await context.sessions.remove(c.var.session.id);
        clearSessionCookie(c);
        return c.body(null, 204);
      },
    )
    .get(
      '/me',
      describeRoute({
        summary: 'Show the signed-in user, whether they have a profile photo and their preferences',
        responses: { 200: describedJson('Signed-in user', meResponse), ...failureResponses('signInRequired') },
      }),
      signedIn,
      async (c) => {
        const { user } = c.var;
        const [hasPhoto, preferences] = await Promise.all([context.photos.exists(user.id), context.preferences.read(user.id)]);
        return c.json({ user: userJson(user), hasPhoto, preferences }, 200);
      },
    )
    .post(
      '/password',
      describeRoute({
        summary: 'Change the password of the signed-in user',
        requestBody: requiredJsonBody,
        responses: {
          204: { description: 'Password changed' },
          ...failureResponses(...writeFailures, 'passwordInvalid', 'currentPasswordRejected', 'signInRequired', 'tooManyAttempts'),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(passwordBody),
      async (c) => {
        const body = c.req.valid('json');
        const deps = { users: context.users, sessions: context.sessions, throttle: context.throttle, now: context.clock() };
        const caller = { user: c.var.user, sessionId: c.var.session.id, ip: rateLimitAddress(c.var.clientIp) };
        const result = await changePassword(deps, caller, { current: body.current, next: body.next });
        return result === 'changed' ? c.body(null, 204) : fail(c, result);
      },
    );
}
