import { Hono } from 'hono';
import { describeRoute, validator } from 'hono-openapi';
import type { ZodType } from 'zod';
import { accountsKey } from '../forecast/balance-path';
import { boundItems, defaultLayout, type LayoutItems } from '../preferences/card-layout';
import { parsePreferenceChange, preferenceChangeSchema } from '../preferences/preference-change';
import { checkTrendAccounts } from '../preferences/trend-accounts';
import { parseViewOptions, readViewOptions, viewOptionsSchema } from '../preferences/view-options';
import type { ViewPage } from '../preferences/view-pages';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { notFoundParam } from './item-param';
import { jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { changedPreferencesResponse, viewOptionsReadResponse, viewOptionsResponse, viewPageParam } from './preference-schemas';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const changeFailures = [...writeFailures, ...signedInFailures, 'preferencesInvalid'] as const;

const readFailures = [...signedInFailures, 'notFound'] as const;

const replaceFailures = [...writeFailures, ...signedInFailures, 'notFound', 'viewOptionsInvalid'] as const;

const resetFailures = [...writeFailures, ...signedInFailures, 'notFound'] as const;

function bodyRefusedAs<S extends ZodType>(schema: S, reason: 'preferencesInvalid' | 'viewOptionsInvalid') {
  return validator('json', schema, (result, c) => (result.success ? undefined : fail(c, reason)));
}

async function readableIds(context: AppContext, page: ViewPage, userId: string): Promise<ReadonlySet<string>> {
  if (page !== 'dashboard') return new Set();
  return new Set((await context.readableAccounts.currencies(userId)).keys());
}

const noItems: LayoutItems = { account: new Set(), depot: new Set(), category: new Set() };

/** The items the page's cards may show; only the dashboard has cards bound to one. */
async function layoutItems(context: AppContext, page: ViewPage, userId: string): Promise<LayoutItems> {
  return page === 'dashboard' ? context.layoutItems.of(userId) : noItems;
}

/** The accounts of the dashboard's trend that the forecast's runs would read now, whatever their order; null for the default ones. */
async function trendAccountsKey(context: AppContext, userId: string): Promise<string | null> {
  const [stored, readable] = await Promise.all([context.viewOptions.read(userId, 'dashboard'), readableIds(context, 'dashboard', userId)]);
  const { trendAccounts } = readViewOptions('dashboard', stored, readable, noItems);
  return trendAccounts === null ? null : accountsKey(trendAccounts);
}

/** Runs a write of the page's options, and has the cash forecast again when it really changed the accounts of the trend. */
async function withForecastOfTrend<T>(context: AppContext, page: ViewPage, userId: string, write: () => Promise<T>): Promise<T> {
  if (page !== 'dashboard' || !context.forecastModelEnabled()) return write();
  const before = await trendAccountsKey(context, userId);
  const written = await write();
  if ((await trendAccountsKey(context, userId)) !== before) context.forecaster.request(userId);
  return written;
}

export function createPreferenceRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const viewPage = notFoundParam(viewPageParam);
  return new Hono<ApiEnv>()
    .patch(
      '/',
      describeRoute({
        summary: 'Change some of your preferences',
        requestBody: requiredJsonBody,
        responses: {
          200: describedJson('All preferences after the change', changedPreferencesResponse),
          ...failureResponses(...changeFailures),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      bodyRefusedAs(preferenceChangeSchema, 'preferencesInvalid'),
      async (c) => {
        const parsed = parsePreferenceChange(c.req.valid('json'));
        if ('reason' in parsed) return fail(c, parsed.reason);
        const preferences = await context.preferences.change(c.var.user.id, parsed.change, context.clock());
        return preferences === 'userMissing' ? fail(c, 'signInRequired') : c.json({ preferences }, 200);
      },
    )
    .get(
      '/views/:page',
      describeRoute({
        summary: 'Show the view options of one page, stored or default',
        responses: {
          200: describedJson('View options and the default layout of the page', viewOptionsReadResponse),
          ...failureResponses(...readFailures),
        },
      }),
      signedIn,
      viewPage,
      async (c) => {
        const { page } = c.req.valid('param');
        const userId = c.var.user.id;
        const [stored, readable, items] = await Promise.all([
          context.viewOptions.read(userId, page),
          readableIds(context, page, userId),
          layoutItems(context, page, userId),
        ]);
        return c.json({ options: readViewOptions(page, stored, readable, items), defaultLayout: defaultLayout(page) }, 200);
      },
    )
    .put(
      '/views/:page',
      describeRoute({
        summary: 'Replace the view options of one page',
        requestBody: requiredJsonBody,
        responses: { 200: describedJson('View options saved', viewOptionsResponse), ...failureResponses(...replaceFailures) },
      }),
      writes,
      signedIn,
      viewPage,
      jsonObject,
      bodyRefusedAs(viewOptionsSchema, 'viewOptionsInvalid'),
      async (c) => {
        const { page } = c.req.valid('param');
        const userId = c.var.user.id;
        const parsed = parseViewOptions(page, c.req.valid('json'));
        if ('reason' in parsed) return fail(c, parsed.reason);
        const trendAccounts = 'trendAccounts' in parsed.options ? (parsed.options.trendAccounts ?? []) : [];
        if (trendAccounts.length > 0) {
          const checked = checkTrendAccounts(trendAccounts, await context.readableAccounts.currencies(userId));
          if ('reason' in checked) return fail(c, checked.reason);
        }
        const shown = boundItems(parsed.options.layout);
        if (shown.length > 0) {
          const items = await layoutItems(context, page, userId);
          if (shown.some(({ type, id }) => !items[type].has(id))) return fail(c, 'notFound');
        }
        const saved = await withForecastOfTrend(context, page, userId, () =>
          context.viewOptions.replace(userId, page, parsed.options, context.clock()),
        );
        return saved === 'saved' ? c.json({ options: parsed.options }, 200) : fail(c, 'signInRequired');
      },
    )
    .delete(
      '/views/:page',
      describeRoute({
        summary: 'Reset the view options of one page to the defaults',
        description: bodylessWrite,
        responses: { 204: { description: 'View options reset, or there were none' }, ...failureResponses(...resetFailures) },
      }),
      writes,
      signedIn,
      viewPage,
      async (c) => {
        const { page } = c.req.valid('param');
        const userId = c.var.user.id;
        await withForecastOfTrend(context, page, userId, () => context.viewOptions.reset(userId, page));
        return c.body(null, 204);
      },
    );
}
