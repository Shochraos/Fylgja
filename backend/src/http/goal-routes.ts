import { Hono } from 'hono';
import { describeRoute, validator } from 'hono-openapi';
import type { ZodType } from 'zod';
import { goalChangeSchema, goalInputReason, newGoalSchema } from '../goals/goal-input';
import { goalBookingJson, goalJson } from '../read-api/goal-json';
import { GoalReads } from '../read-api/goal-reads';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import {
  createdGoalResponse,
  goalBookingsQuery,
  goalBookingsResponse,
  goalMatchResponse,
  goalsResponse,
  goalTagsBody,
} from './goal-schemas';
import { notFoundParam } from './item-param';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { itemIdParam, readQuery } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const itemFailures = [...writeFailures, ...signedInFailures, 'notFound'] as const;

const fieldFailures = ['nameInvalid', 'amountInvalid', 'dayInvalid', 'currencyInvalid'] as const;

const createFailures = [...itemFailures, ...fieldFailures, 'goalLimitReached'] as const;

const changeFailures = [...itemFailures, ...fieldFailures] as const;

const tagFailures = [...itemFailures, 'goalMismatch'] as const;

const bookingFailures = [...signedInFailures, 'invalidRequest', 'notFound'] as const;

function goalBody<S extends ZodType>(schema: S) {
  return validator('json', schema, (result, c) => (result.success ? undefined : fail(c, goalInputReason(result.error))));
}

export function createGoalRoutes(context: AppContext) {
  const reads = new GoalReads(context.goalReads, context.clock);
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const goalId = notFoundParam(itemIdParam);
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'List your savings goals with their figures today, active ones first, then by name',
        responses: { 200: describedJson('Savings goals', goalsResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      async (c) => c.json({ goals: (await reads.list(c.var.user.id)).map(goalJson) }, 200),
    )
    .post(
      '/',
      describeRoute({
        summary: 'Add a savings goal on an account balance or on tagged bookings; at most 50',
        requestBody: requiredJsonBody,
        responses: { 201: describedJson('Savings goal added', createdGoalResponse), ...failureResponses(...createFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      goalBody(newGoalSchema),
      async (c) => {
        const created = await context.goals.create(c.var.user.id, c.req.valid('json'), context.clock());
        if (created === 'userMissing') return fail(c, 'signInRequired');
        return typeof created === 'string' ? fail(c, created) : c.json({ id: created.id }, 201);
      },
    )
    .put(
      '/tags',
      describeRoute({
        summary: 'Tag bookings you own to one of your savings goals, or take them off their goals with null',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Bookings tagged' }, ...failureResponses(...tagFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(goalTagsBody),
      async (c) => {
        const { bookings, goalId: chosen } = c.req.valid('json');
        const tagged = await context.goalTags.tag(c.var.user.id, bookings, chosen);
        if (tagged === 'userMissing') return fail(c, 'signInRequired');
        return tagged === 'done' ? c.body(null, 204) : fail(c, tagged);
      },
    )
    .get(
      '/:id/bookings',
      describeRoute({
        summary: 'List the bookings tagged to one of your savings goals, newest first and paged',
        responses: {
          200: describedJson('One page of bookings and their number', goalBookingsResponse),
          ...failureResponses(...bookingFailures),
        },
      }),
      signedIn,
      goalId,
      readQuery(goalBookingsQuery),
      async (c) => {
        const page = await context.goalReads.bookings(c.var.user.id, c.req.valid('param').id, c.req.valid('query'));
        if (page === 'notFound') return fail(c, page);
        return c.json({ bookings: page.bookings.map(goalBookingJson), total: page.total }, 200);
      },
    )
    .post(
      '/:id/match',
      describeRoute({
        summary: 'Start a run that tags the bookings like those you tagged to one of your savings goals, or queue it',
        description: bodylessWrite,
        responses: { 202: { description: 'Run started or queued' }, ...failureResponses(...tagFailures) },
      }),
      writes,
      signedIn,
      goalId,
      async (c) => {
        const { id } = c.req.valid('param');
        const taking = await context.goalReads.taking(c.var.user.id, id);
        if (taking !== 'yes') return fail(c, taking);
        context.goalTagger.match(c.var.user.id, id);
        return c.body(null, 202);
      },
    )
    .get(
      '/:id/match',
      describeRoute({
        summary: 'Show whether a run you asked for on one of your savings goals goes on, and how many bookings it tagged',
        responses: { 200: describedJson('The last run', goalMatchResponse), ...failureResponses(...signedInFailures, 'notFound') },
      }),
      signedIn,
      goalId,
      async (c) => {
        const { id } = c.req.valid('param');
        if ((await context.goalReads.taking(c.var.user.id, id)) === 'notFound') return fail(c, 'notFound');
        return c.json(context.goalTagger.matchOf(id), 200);
      },
    )
    .patch(
      '/:id',
      describeRoute({
        summary: 'Change some fields of one of your savings goals, archive it or restore it',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Savings goal changed' }, ...failureResponses(...changeFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      goalBody(goalChangeSchema),
      goalId,
      async (c) => {
        const changed = await context.goals.change(c.var.user.id, c.req.valid('param').id, c.req.valid('json'), context.clock());
        if (changed === 'userMissing') return fail(c, 'signInRequired');
        return changed === 'done' ? c.body(null, 204) : fail(c, changed);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary: 'Delete one of your savings goals with its tags; the bookings stay',
        description: bodylessWrite,
        responses: { 204: { description: 'Savings goal deleted' }, ...failureResponses(...itemFailures) },
      }),
      writes,
      signedIn,
      goalId,
      async (c) => {
        const { id } = c.req.valid('param');
        const removed = await context.goals.remove(c.var.user.id, id);
        if (removed === 'userMissing') return fail(c, 'signInRequired');
        if (removed !== 'done') return fail(c, removed);
        context.goalTagger.forget(id);
        return c.body(null, 204);
      },
    );
}
