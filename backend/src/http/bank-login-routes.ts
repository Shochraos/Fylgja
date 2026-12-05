import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { describeRoute } from 'hono-openapi';
import { parseBankCredentials } from '../banking/bank-credentials';
import { ingBankCode } from '../banking/fints/ing-account-match';
import type { RunKind } from '../banking/run-kind';
import { bankLoginJson, isIngLogin } from '../read-api/bank-login-json';
import { recoverLoginRun } from '../sync-jobs/login-recovery';
import type { ApiEnv, SignedInEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import {
  credentialsBody,
  loginIdParam,
  loginResponse,
  loginsResponse,
  newLoginBody,
  parseLoginLabel,
  recoverResponse,
  renameBody,
} from './bank-login-schemas';
import { notFoundParam } from './item-param';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

type LoginParam = { out: { param: { id: string } } };

const loginFailures = [...signedInFailures, 'notFound'] as const;

const changeFailures = [...writeFailures, ...loginFailures] as const;

const runFailures = [...changeFailures, 'runInProgress'] as const;

export function createBankLoginRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const loginId = notFoundParam(loginIdParam);
  const held = createMiddleware<SignedInEnv, string, LoginParam>(async (c, next) => {
    const state = await context.bankLogins.state(c.var.user.id, c.req.valid('param').id);
    if (state === undefined || !isIngLogin(state)) return fail(c, 'notFound');
    await next();
  });
  const loginOf = async (userId: string, id: string) => {
    const running = context.runner.running(id);
    const state = await context.bankLogins.state(userId, id);
    return state === undefined ? undefined : bankLoginJson(state, running);
  };
  const loginsOf = async (userId: string) => {
    const states = await context.bankLogins.list(userId);
    const logins = await Promise.all(
      states.map((state) => {
        const running = context.runner.running(state.id);
        const finishedSinceRead = running === undefined && state.lastRun !== null && state.lastRun.finishedAt === null;
        return finishedSinceRead ? loginOf(userId, state.id) : bankLoginJson(state, running);
      }),
    );
    return logins.filter((login) => login !== undefined);
  };
  const startRun = async (userId: string, id: string, kind: RunKind) => {
    if (context.runner.start(id, kind) === 'runInProgress') return 'runInProgress' as const;
    return (await loginOf(userId, id)) ?? ('notFound' as const);
  };
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'List the bank logins of the user with their state',
        responses: { 200: describedJson('Bank logins', loginsResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      async (c) => c.json({ logins: await loginsOf(c.var.user.id) }, 200),
    )
    .post(
      '/',
      describeRoute({
        summary: 'Add a bank login with its username and PIN, stored sealed and never returned',
        requestBody: requiredJsonBody,
        responses: {
          201: describedJson('The new bank login', loginResponse),
          ...failureResponses(
            ...writeFailures,
            ...signedInFailures,
            'bankUnsupported',
            'labelInvalid',
            'credentialsInvalid',
            'loginDuplicate',
          ),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(newLoginBody),
      async (c) => {
        const body = c.req.valid('json');
        if (body.bank !== 'ing') return fail(c, 'bankUnsupported');
        const label = parseLoginLabel(body.label);
        if (label === undefined) return fail(c, 'labelInvalid');
        const credentials = parseBankCredentials({ username: body.username, pin: body.pin });
        if (credentials === undefined) return fail(c, 'credentialsInvalid');
        const created = await context.bankLogins.create(c.var.user.id, { bankCode: ingBankCode, label, credentials });
        if (created.kind === 'notFound') return fail(c, 'signInRequired');
        if (created.kind === 'loginDuplicate') return fail(c, 'loginDuplicate');
        const login = await loginOf(c.var.user.id, created.id);
        return login === undefined ? fail(c, 'notFound') : c.json(login, 201);
      },
    )
    .get(
      '/:id',
      describeRoute({
        summary: 'Read one bank login with its current run, last run and tracked items',
        responses: { 200: describedJson('The bank login', loginResponse), ...failureResponses(...loginFailures) },
      }),
      signedIn,
      loginId,
      held,
      async (c) => {
        const login = await loginOf(c.var.user.id, c.req.valid('param').id);
        return login === undefined ? fail(c, 'notFound') : c.json(login, 200);
      },
    )
    .patch(
      '/:id',
      describeRoute({
        summary: 'Rename a bank login',
        requestBody: requiredJsonBody,
        responses: {
          200: describedJson('The renamed bank login', loginResponse),
          ...failureResponses(...changeFailures, 'labelInvalid'),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(renameBody),
      loginId,
      held,
      async (c) => {
        const label = parseLoginLabel(c.req.valid('json').label);
        if (label === undefined) return fail(c, 'labelInvalid');
        const { id } = c.req.valid('param');
        if ((await context.bankLogins.rename(c.var.user.id, id, label)) === 'notFound') return fail(c, 'notFound');
        const login = await loginOf(c.var.user.id, id);
        return login === undefined ? fail(c, 'notFound') : c.json(login, 200);
      },
    )
    .put(
      '/:id/credentials',
      describeRoute({
        summary: 'Replace the username and PIN of a bank login and clear its authentication halt',
        requestBody: requiredJsonBody,
        responses: {
          204: { description: 'Credentials stored' },
          ...failureResponses(...runFailures, 'credentialsInvalid', 'loginDuplicate', 'syncRunning'),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(credentialsBody),
      loginId,
      held,
      async (c) => {
        const credentials = parseBankCredentials(c.req.valid('json'));
        if (credentials === undefined) return fail(c, 'credentialsInvalid');
        const { id } = c.req.valid('param');
        if (context.runner.running(id) !== undefined) return fail(c, 'runInProgress');
        const saved = await context.bankCredentials.save(id, credentials);
        return saved === 'saved' ? c.body(null, 204) : fail(c, saved);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary: 'Delete a bank login with its credentials, accounts, depots and their history',
        description: bodylessWrite,
        responses: { 204: { description: 'Bank login deleted' }, ...failureResponses(...runFailures, 'syncRunning') },
      }),
      writes,
      signedIn,
      loginId,
      held,
      async (c) => {
        const { id } = c.req.valid('param');
        if (context.runner.running(id) !== undefined) return fail(c, 'runInProgress');
        const removed = await context.bankLogins.remove(c.var.user.id, id);
        return removed === 'done' ? c.body(null, 204) : fail(c, removed);
      },
    )
    .post(
      '/:id/listing',
      describeRoute({
        summary: 'Start a listing run that fetches the accounts and depots the bank offers',
        description: bodylessWrite,
        responses: { 202: describedJson('The bank login with the started run', loginResponse), ...failureResponses(...runFailures) },
      }),
      writes,
      signedIn,
      loginId,
      held,
      async (c) => {
        const started = await startRun(c.var.user.id, c.req.valid('param').id, 'listing');
        return typeof started === 'string' ? fail(c, started) : c.json(started, 202);
      },
    )
    .post(
      '/:id/sync',
      describeRoute({
        summary: 'Start a sync run that reads every tracked account and depot of the login',
        description: bodylessWrite,
        responses: { 202: describedJson('The bank login with the started run', loginResponse), ...failureResponses(...runFailures) },
      }),
      writes,
      signedIn,
      loginId,
      held,
      async (c) => {
        const started = await startRun(c.var.user.id, c.req.valid('param').id, 'sync');
        return typeof started === 'string' ? fail(c, started) : c.json(started, 202);
      },
    )
    .post(
      '/:id/recover',
      describeRoute({
        summary: 'Close an interrupted run; the login stays halted until its credentials are saved again',
        description: bodylessWrite,
        responses: {
          200: describedJson('Whether a run was recovered', recoverResponse),
          ...failureResponses(...runFailures, 'syncRunning', 'internalError'),
        },
      }),
      writes,
      signedIn,
      loginId,
      held,
      async (c) => {
        const { id } = c.req.valid('param');
        if (context.runner.running(id) !== undefined) return fail(c, 'runInProgress');
        const recovered = await recoverLoginRun(context.db, context.sessionKey, id);
        if (recovered.kind === 'recovered' || recovered.kind === 'notNeeded') return c.json({ result: recovered.kind }, 200);
        return fail(c, recovered.kind === 'busy' ? 'syncRunning' : 'internalError');
      },
    );
}
