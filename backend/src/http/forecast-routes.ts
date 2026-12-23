import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { daysJson, forecastJson, upcomingJson } from '../read-api/forecast-json';
import { ForecastReads } from '../read-api/forecast-reads';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { daysResponse, forecastDaysQuery, forecastQuery, forecastResponse, upcomingQuery, upcomingResponse } from './forecast-schemas';
import { describedJson, failureResponses } from './openapi-responses';
import { readQuery } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';

const readFailures = [...signedInFailures, 'invalidRequest', 'notFound'] as const;

export function createForecastReadRoutes(context: AppContext) {
  const reads = new ForecastReads(context.forecastReads, context.clock, () => context.config.current().forecastModel);
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'Forecast net worth and cash by month from booked history, monthly payments, planned events and assumptions',
        responses: { 200: describedJson('Forecast', forecastResponse), ...failureResponses(...readFailures) },
      }),
      signedIn,
      readQuery(forecastQuery),
      async (c) => {
        const result = await reads.forecast(c.var.user.id, c.req.valid('query'));
        return typeof result === 'string' ? fail(c, result) : c.json(forecastJson(result), 200);
      },
    )
    .get(
      '/days',
      describeRoute({
        summary:
          'List the daily cash and entries of one month, booked up to today and forecast after it, from the first covered month up to 36 months ahead',
        responses: { 200: describedJson('Forecast days', daysResponse), ...failureResponses(...readFailures) },
      }),
      signedIn,
      readQuery(forecastDaysQuery),
      async (c) => {
        const result = await reads.days(c.var.user.id, c.req.valid('query'));
        return typeof result === 'string' ? fail(c, result) : c.json(daysJson(result), 200);
      },
    )
    .get(
      '/upcoming',
      describeRoute({
        summary: 'List the next expected entries on the cash accounts and planned events, and the next income',
        responses: { 200: describedJson('Upcoming entries', upcomingResponse), ...failureResponses(...readFailures) },
      }),
      signedIn,
      readQuery(upcomingQuery),
      async (c) => {
        const result = await reads.upcoming(c.var.user.id, c.req.valid('query'));
        return typeof result === 'string' ? fail(c, result) : c.json(upcomingJson(result), 200);
      },
    );
}
