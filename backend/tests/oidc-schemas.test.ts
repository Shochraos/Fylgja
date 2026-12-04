import { expect, test } from 'bun:test';
import { callbackParameters, linkStartResponse, redirectResponses } from '../src/http/oidc-schemas';

test('the link start response carries only the authorization URL', () => {
  const url = 'https://id.example.test/authorize?state=s';
  expect(linkStartResponse.parse({ url })).toEqual({ url });
  expect(linkStartResponse.safeParse({ url, state: 's' }).data).toEqual({ url });
  for (const body of [{}, { url: 7 }, null]) expect(linkStartResponse.safeParse(body).success).toBe(false);
});

test('a navigation redirect is documented as a body-less 302 with a Location header', () => {
  const responses = redirectResponses('Somewhere');
  expect(Object.keys(responses)).toEqual(['302']);
  expect(responses[302]).toEqual({
    description: 'Somewhere',
    headers: { Location: { description: 'Redirect target', schema: { type: 'string' } } },
  });
});

test('the callback documents its optional query parameters', () => {
  expect(callbackParameters.map((parameter) => `${parameter.in} ${parameter.name} ${parameter.required}`)).toEqual([
    'query code false',
    'query state false',
  ]);
});
