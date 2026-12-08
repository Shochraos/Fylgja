import { expect, test } from 'bun:test';
import { z } from 'zod';
import { describedJson, failureResponses, redirectResponses } from '../../src/http/openapi-responses';

async function accepts(response: ReturnType<typeof describedJson> | undefined, value: unknown): Promise<boolean> {
  const result = await response?.content['application/json'].schema.validate(value);
  return result !== undefined && result.issues === undefined;
}

test('describes a JSON response with its schema', async () => {
  const response = describedJson('Thing', z.object({ ok: z.boolean() }));
  expect(response.description).toBe('Thing');
  expect(await accepts(response, { ok: true })).toBe(true);
  expect(await accepts(response, { ok: 1 })).toBe(false);
});

test('groups failure reasons by status and limits each to its reasons', async () => {
  const responses = failureResponses('invalidRequest', 'setupClosed', 'usernameInvalid', 'originRejected');
  expect(Object.keys(responses).sort()).toEqual(['400', '403']);
  expect(responses['400']?.description).toBe('invalidRequest, usernameInvalid');
  expect(responses['403']?.description).toBe('setupClosed, originRejected');
  expect(await accepts(responses['400'], { error: 'usernameInvalid' })).toBe(true);
  expect(await accepts(responses['400'], { error: 'setupClosed' })).toBe(false);
});

test('a navigation redirect is documented as a body-less 302 with a Location header', () => {
  const responses = redirectResponses('Somewhere');
  expect(Object.keys(responses)).toEqual(['302']);
  expect(responses[302]).toEqual({
    description: 'Somewhere',
    headers: { Location: { description: 'Redirect target', schema: { type: 'string' } } },
  });
});
