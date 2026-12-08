import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { describeRoute, generateSpecs } from 'hono-openapi';
import { z } from 'zod';
import { jsonBody } from '../../src/http/json-body';
import { bodylessWrite, requiredJsonBody } from '../../src/http/openapi-requests';

test('a route described with requiredJsonBody gets a required body with the validator schema', async () => {
  const app = new Hono().post(
    '/x',
    describeRoute({ requestBody: requiredJsonBody, responses: { 204: { description: 'Done' } } }),
    jsonBody(z.object({ note: z.unknown().optional() })),
    (c) => c.body(null, 204),
  );
  const specs = await generateSpecs(app, { defaultValidationErrorResponse: false });
  const operation = (specs.paths['/x'] as Record<string, { readonly requestBody?: unknown }> | undefined)?.post;
  expect(operation?.requestBody).toEqual({
    required: true,
    content: { 'application/json': { schema: { type: 'object', properties: { note: {} } } } },
  });
});

test('the body-less write description states the content type and Origin rule', () => {
  expect(bodylessWrite).toContain('Content-Type: application/json');
  expect(bodylessWrite).toContain('Origin');
});
