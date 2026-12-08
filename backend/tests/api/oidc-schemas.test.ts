import { expect, test } from 'bun:test';
import { callbackParameters, linkStartResponse } from '../../src/http/oidc-schemas';

test('the link start response carries only the authorization URL', () => {
  const url = 'https://id.example.test/authorize?state=s';
  expect(linkStartResponse.parse({ url })).toEqual({ url });
  expect(linkStartResponse.safeParse({ url, state: 's' }).data).toEqual({ url });
  for (const body of [{}, { url: 7 }, null]) expect(linkStartResponse.safeParse(body).success).toBe(false);
});

test('the callback documents its optional query parameters', () => {
  expect(callbackParameters.map((parameter) => `${parameter.in} ${parameter.name} ${parameter.required}`)).toEqual([
    'query code false',
    'query state false',
  ]);
});
