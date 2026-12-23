import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { neededPayees } from '../categories/sorting-kinds';
import { timestamp } from '../read-api/read-json';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { sortingResponse, sortingSwitchBody } from './category-sorting-schemas';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const failures = [...writeFailures, ...signedInFailures] as const;

export function createCategorySortingRoutes(context: AppContext) {
  const { sorter, sortingReads, sortingWrites } = context;
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'Show the switch for automatic categories and how your last run ended',
        responses: { 200: describedJson('Automatic categories', sortingResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      async (c) => {
        const userId = c.var.user.id;
        // Asked before the stored state, so that a client never sees a finished run with the figures of the one before.
        const [running, failed] = [sorter.running(userId), sorter.failed(userId)];
        const { enabled, ranAt, model, payees, set, suggested } = await sortingReads.status(userId);
        return c.json({ enabled, running, failed, ranAt: timestamp(ranAt), model, payees, neededPayees, set, suggested }, 200);
      },
    )
    .patch(
      '/',
      describeRoute({
        summary: 'Switch the sorting of new bookings on or off; off also removes the suggestions',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Switch saved' }, ...failureResponses(...failures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(sortingSwitchBody),
      async (c) => {
        const saved = await sortingWrites.setEnabled(c.var.user.id, c.req.valid('json').enabled);
        return saved === 'done' ? c.body(null, 204) : fail(c, 'signInRequired');
      },
    )
    .post(
      '/run',
      describeRoute({
        summary: 'Start a run that sorts all your bookings without a category, or queue it behind the current one',
        description: bodylessWrite,
        responses: { 202: { description: 'Run started or queued' }, ...failureResponses(...failures) },
      }),
      writes,
      signedIn,
      (c) => {
        sorter.sortOlder(c.var.user.id);
        return c.body(null, 202);
      },
    );
}
