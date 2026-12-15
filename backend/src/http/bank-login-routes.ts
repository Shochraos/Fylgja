import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { describeRoute } from 'hono-openapi';
import { defaultAutomaticSync, parseAutomaticSync, parseAutomaticSyncChange } from '../banking/automatic-sync';
import { parseBankCredentials } from '../banking/bank-credentials';
import { parseDisplayLabel } from '../banking/display-label';
import { ingBankCode } from '../banking/fints/ing-account-match';
import { BankLoginReads } from '../read-api/bank-login-reads';
import { timestamp } from '../read-api/read-json';
import type { BankLoginChange } from '../storage/postgres-bank-logins';
import { PostgresTrackedItems } from '../storage/postgres-tracked-items';
import { PostgresWebSignIn } from '../storage/postgres-web-sign-in';
import { recoverLoginRun } from '../sync-jobs/login-recovery';
import type { ApiEnv, SignedInEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import {
  changeBody,
  credentialsBody,
  loginIdParam,
  loginResponse,
  loginsResponse,
  newLoginBody,
  recoverResponse,
} from './bank-login-schemas';
import { notFoundParam } from './item-param';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { sessionGuard, signedInFailures } from './session-guard';
import { chosenKind, listingResponse, trackAccountBody, trackDepotBody, trackedResponse } from './tracked-item-schemas';
import { writeFailures, writeGuards } from './write-guards';

type LoginParam = { out: { param: { id: string } } };

const loginFailures = [...signedInFailures, 'notFound'] as const;

const changeFailures = [...writeFailures, ...loginFailures] as const;

const runFailures = [...changeFailures, 'runInProgress'] as const;

const trackFailures = [
  ...runFailures,
  'displayNameInvalid',
  'notInListing',
  'entryUnsupported',
  'trackLimitReached',
  'alreadyTracked',
  'syncRunning',
] as const;

function loginChangeOf(body: { readonly label?: unknown; readonly sync?: unknown }): BankLoginChange | 'labelInvalid' | 'invalidRequest' {
  if (body.label === undefined && body.sync === undefined) return 'invalidRequest';
  const label = body.label === undefined ? undefined : parseDisplayLabel(body.label);
  if (body.label !== undefined && label === undefined) return 'labelInvalid';
  const sync = body.sync === undefined ? undefined : parseAutomaticSyncChange(body.sync);
  if (body.sync !== undefined && sync === undefined) return 'invalidRequest';
  return { ...(label === undefined ? {} : { label }), ...(sync === undefined ? {} : { sync }) };
}

export function createBankLoginRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const loginId = notFoundParam(loginIdParam);
  const reads = new BankLoginReads(context.bankLogins, context.runner, context.clock);
  const tracked = new PostgresTrackedItems(context.db);
  const webSignIns = new PostgresWebSignIn(context.db);
  const held = createMiddleware<SignedInEnv, string, LoginParam>(async (c, next) => {
    if (!(await reads.held(c.var.user.id, c.req.valid('param').id))) return fail(c, 'notFound');
    await next();
  });
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'List the bank logins of the user with their state',
        responses: { 200: describedJson('Bank logins', loginsResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      async (c) => c.json({ logins: await reads.logins(c.var.user.id) }, 200),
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
            'loginLimitReached',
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
        const label = parseDisplayLabel(body.label);
        if (label === undefined) return fail(c, 'labelInvalid');
        const credentials = parseBankCredentials({ username: body.username, pin: body.pin });
        if (credentials === undefined) return fail(c, 'credentialsInvalid');
        const sync = body.sync === undefined ? defaultAutomaticSync : parseAutomaticSync(body.sync);
        if (sync === undefined) return fail(c, 'invalidRequest');
        const input = { bankCode: ingBankCode, label, credentials, sync };
        const created = await context.bankLogins.create(c.var.user.id, input, context.clock());
        if (created.kind === 'notFound') return fail(c, 'signInRequired');
        if (created.kind === 'loginDuplicate' || created.kind === 'loginLimitReached') return fail(c, created.kind);
        const login = await reads.login(c.var.user.id, created.id);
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
        const login = await reads.login(c.var.user.id, c.req.valid('param').id);
        return login === undefined ? fail(c, 'notFound') : c.json(login, 200);
      },
    )
    .patch(
      '/:id',
      describeRoute({
        summary: 'Rename a bank login or change its automatic sync',
        requestBody: requiredJsonBody,
        responses: {
          200: describedJson('The changed bank login', loginResponse),
          ...failureResponses(...changeFailures, 'labelInvalid'),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(changeBody),
      loginId,
      held,
      async (c) => {
        const change = loginChangeOf(c.req.valid('json'));
        if (typeof change === 'string') return fail(c, change);
        const { id } = c.req.valid('param');
        if ((await context.bankLogins.change(c.var.user.id, id, change, context.clock())) === 'notFound') return fail(c, 'notFound');
        const login = await reads.login(c.var.user.id, id);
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
        const saved = await context.runner.exclusive(id, () => context.bankCredentials.save(id, credentials, context.clock()));
        return saved === 'saved' ? c.body(null, 204) : fail(c, saved);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary:
          'Delete a bank login with its credentials, depots and the accounts only you own; joint accounts stay detached for their co-owners',
        description: bodylessWrite,
        responses: { 204: { description: 'Bank login deleted' }, ...failureResponses(...runFailures, 'syncRunning') },
      }),
      writes,
      signedIn,
      loginId,
      held,
      async (c) => {
        const { id } = c.req.valid('param');
        const removed = await context.runner.exclusive(id, () => context.bankLogins.remove(c.var.user.id, id));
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
        const started = await reads.start(c.var.user.id, c.req.valid('param').id, 'listing');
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
        const started = await reads.start(c.var.user.id, c.req.valid('param').id, 'sync');
        return typeof started === 'string' ? fail(c, started) : c.json(started, 202);
      },
    )
    .post(
      '/:id/recover',
      describeRoute({
        summary: 'Close an interrupted run; the login stays halted until Done or a credential save',
        description: bodylessWrite,
        responses: {
          200: describedJson('Whether a run was recovered', recoverResponse),
          ...failureResponses(...runFailures, 'syncRunning', 'recoveryFailed'),
        },
      }),
      writes,
      signedIn,
      loginId,
      held,
      async (c) => {
        const { id } = c.req.valid('param');
        const recovered = await context.runner.exclusive(id, () => recoverLoginRun(context.db, context.sessionKey, id));
        if (recovered === 'runInProgress') return fail(c, recovered);
        if (recovered.kind === 'recovered' || recovered.kind === 'notNeeded') return c.json({ result: recovered.kind }, 200);
        return fail(c, recovered.kind === 'busy' ? 'syncRunning' : 'recoveryFailed');
      },
    )
    .post(
      '/:id/web-sign-in',
      describeRoute({
        summary: 'Confirm that you signed in to online banking; restarts the 90-day timer and lifts an authentication halt',
        description: bodylessWrite,
        responses: { 200: describedJson('The bank login', loginResponse), ...failureResponses(...runFailures, 'syncRunning') },
      }),
      writes,
      signedIn,
      loginId,
      held,
      async (c) => {
        const { id } = c.req.valid('param');
        const confirmed = await context.runner.exclusive(id, () => webSignIns.confirm(id, context.clock()));
        if (confirmed !== 'confirmed') return fail(c, confirmed);
        const login = await reads.login(c.var.user.id, id);
        return login === undefined ? fail(c, 'notFound') : c.json(login, 200);
      },
    )
    .get(
      '/:id/listing',
      describeRoute({
        summary: 'Show the accounts and depots of the last listing and which of them you track',
        responses: { 200: describedJson('The last listing', listingResponse), ...failureResponses(...loginFailures) },
      }),
      signedIn,
      loginId,
      held,
      async (c) => {
        const listing = await tracked.listing(c.var.user.id, c.req.valid('param').id);
        if (listing === undefined) return fail(c, 'notFound');
        return c.json({ listedAt: timestamp(listing.listedAt), entries: [...listing.entries] }, 200);
      },
    )
    .post(
      '/:id/accounts',
      describeRoute({
        summary:
          'Track an account of the last listing; a detached account you own re-attaches from its checkpoint, a new one syncs from 89 days before today',
        requestBody: requiredJsonBody,
        responses: {
          201: describedJson('The tracked account', trackedResponse),
          ...failureResponses(...trackFailures, 'kindInvalid', 'kindRequired'),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(trackAccountBody),
      loginId,
      held,
      async (c) => {
        const body = c.req.valid('json');
        const displayName = parseDisplayLabel(body.displayName);
        if (displayName === undefined) return fail(c, 'displayNameInvalid');
        const kind = chosenKind(body.kind);
        if (kind === 'kindInvalid') return fail(c, kind);
        const { iban } = body;
        if (typeof iban !== 'string') return fail(c, 'notInListing');
        const { id } = c.req.valid('param');
        const account = { iban, displayName, ...(kind === undefined ? {} : { kind }) };
        const result = await context.runner.exclusive(id, () => tracked.trackAccount(c.var.user.id, id, account));
        if (result === 'runInProgress') return fail(c, result);
        return result.kind === 'tracked' ? c.json({ id: result.id }, 201) : fail(c, result.kind);
      },
    )
    .post(
      '/:id/depots',
      describeRoute({
        summary: 'Track a depot of the last listing',
        requestBody: requiredJsonBody,
        responses: { 201: describedJson('The tracked depot', trackedResponse), ...failureResponses(...trackFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(trackDepotBody),
      loginId,
      held,
      async (c) => {
        const body = c.req.valid('json');
        const displayName = parseDisplayLabel(body.displayName);
        if (displayName === undefined) return fail(c, 'displayNameInvalid');
        const { depotNumber } = body;
        if (typeof depotNumber !== 'string') return fail(c, 'notInListing');
        const { id } = c.req.valid('param');
        const result = await context.runner.exclusive(id, () => tracked.trackDepot(c.var.user.id, id, { depotNumber, displayName }));
        if (result === 'runInProgress') return fail(c, result);
        return result.kind === 'tracked' ? c.json({ id: result.id }, 201) : fail(c, result.kind);
      },
    );
}
