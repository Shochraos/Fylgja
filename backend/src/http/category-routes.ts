import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { parseCategoryName, parseColour } from '../categories/category-rules';
import type { CategoryChange } from '../storage/postgres-categories';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { assignmentBody, categoriesResponse, categoryBody, categoryChangeBody, createdCategoryResponse } from './category-schemas';
import { notFoundParam } from './item-param';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { itemIdParam } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const nameFailures = ['categoryNameInvalid', 'categoryNameTaken', 'colourInvalid'] as const;

const createFailures = [...writeFailures, ...signedInFailures, ...nameFailures, 'categoryLimitReached'] as const;

const changeFailures = [...writeFailures, ...signedInFailures, 'notFound', ...nameFailures, 'categoryBuiltIn'] as const;

const removeFailures = [...writeFailures, ...signedInFailures, 'notFound', 'categoryBuiltIn'] as const;

const assignFailures = [...writeFailures, ...signedInFailures, 'notFound'] as const;

type ChangeReason = (typeof nameFailures)[number];

interface CategoryFields {
  readonly name?: unknown;
  readonly colour?: unknown;
}

function parsedChange(body: CategoryFields): { readonly change: CategoryChange } | { readonly reason: ChangeReason } {
  const name = body.name === undefined ? undefined : parseCategoryName(body.name);
  if (name !== undefined && 'reason' in name) return name;
  const colour = body.colour === undefined ? undefined : parseColour(body.colour);
  if (colour === 'colourInvalid') return { reason: colour };
  return { change: { ...(name === undefined ? {} : { name: name.name }), ...(colour === undefined ? {} : { colour }) } };
}

export function createCategoryRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const categoryId = notFoundParam(itemIdParam);
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'List your categories, the built-in Transfer first, then by name',
        responses: { 200: describedJson('Categories', categoriesResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      async (c) => {
        const categories = await context.categories.list(c.var.user.id);
        return c.json({ categories: categories.map(({ id, name, colour, builtIn }) => ({ id, name, colour, builtIn })) }, 200);
      },
    )
    .post(
      '/',
      describeRoute({
        summary: 'Add a category',
        requestBody: requiredJsonBody,
        responses: { 201: describedJson('Category added', createdCategoryResponse), ...failureResponses(...createFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(categoryBody),
      async (c) => {
        const body = c.req.valid('json');
        const name = parseCategoryName(body.name);
        if ('reason' in name) return fail(c, name.reason);
        const colour = parseColour(body.colour);
        if (colour === 'colourInvalid') return fail(c, colour);
        const created = await context.categories.create(c.var.user.id, { name: name.name, colour });
        return typeof created === 'string' ? fail(c, created) : c.json({ id: created.id }, 201);
      },
    )
    .put(
      '/assignments',
      describeRoute({
        summary: 'Put bookings you own into one of your categories, or back to Uncategorized with null',
        description:
          '`source` puts an automatic category back, as an undo does, and needs a `categoryId`. Without it the choice is your own.',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Categories assigned' }, ...failureResponses(...assignFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(assignmentBody),
      async (c) => {
        const { bookings, categoryId: chosen, source } = c.req.valid('json');
        const assigned = await context.categories.assign(c.var.user.id, bookings, chosen, source);
        return assigned === 'done' ? c.body(null, 204) : fail(c, assigned);
      },
    )
    .patch(
      '/:id',
      describeRoute({
        summary: 'Rename one of your categories or change its colour',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Category changed' }, ...failureResponses(...changeFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(categoryChangeBody),
      categoryId,
      async (c) => {
        const parsed = parsedChange(c.req.valid('json'));
        if ('reason' in parsed) return fail(c, parsed.reason);
        const updated = await context.categories.update(c.var.user.id, c.req.valid('param').id, parsed.change);
        return updated === 'done' ? c.body(null, 204) : fail(c, updated);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary: 'Delete one of your categories; its bookings return to Uncategorized',
        description: bodylessWrite,
        responses: { 204: { description: 'Category deleted' }, ...failureResponses(...removeFailures) },
      }),
      writes,
      signedIn,
      categoryId,
      async (c) => {
        const removed = await context.categories.remove(c.var.user.id, c.req.valid('param').id);
        return removed === 'done' ? c.body(null, 204) : fail(c, removed);
      },
    );
}
