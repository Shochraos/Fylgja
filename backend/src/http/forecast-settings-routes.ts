import { Hono } from 'hono';
import { describeRoute, validator } from 'hono-openapi';
import type { ZodType } from 'zod';
import { assumptionsSchema, forecastInputReason, plannedEventChangeSchema, plannedEventSchema } from '../forecast/forecast-settings-input';
import { assumptionsJson, plannedEventJson } from '../read-api/forecast-settings-json';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { changedEventResponse, plannedEventsResponse, storedAssumptionsResponse } from './forecast-schemas';
import { notFoundParam } from './item-param';
import { jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { itemIdParam } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const eventFieldFailures = ['nameInvalid', 'dayInvalid', 'amountInvalid', 'currencyInvalid'] as const;

const createFailures = [...writeFailures, ...signedInFailures, ...eventFieldFailures, 'eventLimitReached'] as const;

const changeFailures = [...writeFailures, ...signedInFailures, 'notFound', ...eventFieldFailures] as const;

const deleteFailures = [...writeFailures, ...signedInFailures, 'notFound'] as const;

const replaceFailures = [...writeFailures, ...signedInFailures, 'amountInvalid'] as const;

function forecastBody<S extends ZodType>(schema: S) {
  return validator('json', schema, (result, c) => (result.success ? undefined : fail(c, forecastInputReason(result.error))));
}

export function createForecastSettingsRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const eventId = notFoundParam(itemIdParam);
  return new Hono<ApiEnv>()
    .get(
      '/events',
      describeRoute({
        summary: 'List your planned events by day, then name',
        responses: { 200: describedJson('Planned events', plannedEventsResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      async (c) => {
        const events = await context.forecastSettings.listEvents(c.var.user.id);
        return c.json({ events: events.map(plannedEventJson) }, 200);
      },
    )
    .post(
      '/events',
      describeRoute({
        summary: 'Add a planned event, once or yearly; at most 200',
        requestBody: requiredJsonBody,
        responses: { 201: describedJson('Planned event added', changedEventResponse), ...failureResponses(...createFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      forecastBody(plannedEventSchema),
      async (c) => {
        const created = await context.forecastSettings.createEvent(c.var.user.id, c.req.valid('json'), context.clock());
        if (created === 'userMissing') return fail(c, 'signInRequired');
        return typeof created === 'string' ? fail(c, created) : c.json({ event: plannedEventJson(created.event) }, 201);
      },
    )
    .patch(
      '/events/:id',
      describeRoute({
        summary: 'Change some fields of one of your planned events',
        requestBody: requiredJsonBody,
        responses: { 200: describedJson('Planned event changed', changedEventResponse), ...failureResponses(...changeFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      forecastBody(plannedEventChangeSchema),
      eventId,
      async (c) => {
        const updated = await context.forecastSettings.updateEvent(c.var.user.id, c.req.valid('param').id, c.req.valid('json'));
        return updated === 'notFound' ? fail(c, updated) : c.json({ event: plannedEventJson(updated.event) }, 200);
      },
    )
    .delete(
      '/events/:id',
      describeRoute({
        summary: 'Delete one of your planned events',
        description: bodylessWrite,
        responses: { 204: { description: 'Planned event deleted' }, ...failureResponses(...deleteFailures) },
      }),
      writes,
      signedIn,
      eventId,
      async (c) => {
        const deleted = await context.forecastSettings.deleteEvent(c.var.user.id, c.req.valid('param').id);
        return deleted === 'deleted' ? c.body(null, 204) : fail(c, deleted);
      },
    )
    .get(
      '/assumptions',
      describeRoute({
        summary: 'Show your forecast assumptions, stored or default',
        responses: { 200: describedJson('Forecast assumptions', storedAssumptionsResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      async (c) => c.json({ assumptions: assumptionsJson(await context.forecastSettings.assumptions(c.var.user.id)) }, 200),
    )
    .put(
      '/assumptions',
      describeRoute({
        summary: 'Replace your forecast assumptions',
        requestBody: requiredJsonBody,
        responses: { 200: describedJson('Forecast assumptions saved', storedAssumptionsResponse), ...failureResponses(...replaceFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      forecastBody(assumptionsSchema),
      async (c) => {
        const saved = await context.forecastSettings.replaceAssumptions(c.var.user.id, c.req.valid('json'));
        return saved === 'userMissing' ? fail(c, 'signInRequired') : c.json({ assumptions: assumptionsJson(saved) }, 200);
      },
    );
}
