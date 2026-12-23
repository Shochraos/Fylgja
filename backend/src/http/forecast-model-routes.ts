import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { ApiEnv } from './api-env';
import type { AppContext } from './app-context';
import { forecastModelResponse } from './forecast-schemas';
import { bodylessWrite } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

export function createForecastModelRoutes(context: AppContext) {
  const { forecaster, forecastModelEnabled } = context;
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'Show whether the model forecasts the cash, whether your run goes on and whether your last one failed',
        responses: { 200: describedJson('Forecast model', forecastModelResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      (c) => {
        const userId = c.var.user.id;
        return c.json({ enabled: forecastModelEnabled(), running: forecaster.running(userId), failed: forecaster.failed(userId) }, 200);
      },
    )
    .post(
      '/run',
      describeRoute({
        summary: 'Start a run that forecasts your cash with the model, or queue it; nothing runs while the model is not enabled',
        description: bodylessWrite,
        responses: {
          202: { description: 'Run started, queued or not needed' },
          ...failureResponses(...writeFailures, ...signedInFailures),
        },
      }),
      writes,
      signedIn,
      (c) => {
        forecaster.request(c.var.user.id);
        return c.body(null, 202);
      },
    );
}
