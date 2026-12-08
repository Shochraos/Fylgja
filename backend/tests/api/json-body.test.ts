import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { z } from 'zod';
import type { ApiEnv } from '../../src/http/api-env';
import { jsonBody, jsonObject, limitedJsonObject } from '../../src/http/json-body';

const schema = z.object({ name: z.string(), rest: z.unknown() });

const app = new Hono<ApiEnv>().post('/', jsonObject, jsonBody(schema), (c) => c.json(c.req.valid('json')));

function post(body: BodyInit, contentType = 'application/json'): Promise<Response> {
  return Promise.resolve(app.request('/', { method: 'POST', body, headers: { 'content-type': contentType } }));
}

async function expectInvalid(response: Response): Promise<void> {
  expect(response.status).toBe(400);
  expect(await response.text()).toBe('{"error":"invalidRequest"}');
}

test('passes a valid JSON object to the handler', async () => {
  const response = await post('{"name":"a","rest":[1],"extra":true}');
  expect(await response.json()).toEqual({ name: 'a', rest: [1] });
});

test('reads a body with whitespace and a declared length', async () => {
  const body = '{ "name" : "a" ,\n  "rest" : 1 }';
  const headers = { 'content-type': 'application/json', 'content-length': String(body.length) };
  const response = await app.request('/', { method: 'POST', body, headers });
  expect(await response.json()).toEqual({ name: 'a', rest: 1 });
});

test('answers invalidRequest for malformed JSON, invalid UTF-8 and non-objects', async () => {
  await expectInvalid(await post('name=a'));
  await expectInvalid(await post(new Uint8Array([0x7b, 0x22, 0x6e, 0x61, 0x6d, 0x65, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])));
  await expectInvalid(await post('["a"]'));
  await expectInvalid(await post('null'));
  await expectInvalid(await post(''));
  await expectInvalid(await post('{"name":"a"}', 'text/plain'));
});

test('a limited JSON object reader takes a larger body and refuses one byte more', async () => {
  const large = new Hono<ApiEnv>().post('/', limitedJsonObject(100_000), jsonBody(schema), (c) => c.json(c.req.valid('json')));
  const exact = `{"name":"a","rest":"${'x'.repeat(100_000 - 22)}"}`;
  expect(exact.length).toBe(100_000);
  const headers = { 'content-type': 'application/json' };
  const ok = await large.request('/', { method: 'POST', body: exact, headers });
  expect(await ok.json()).toEqual({ name: 'a', rest: 'x'.repeat(100_000 - 22) });
  await expectInvalid(await large.request('/', { method: 'POST', body: `${exact} `, headers }));
  await expectInvalid(await post(exact));
});

test('answers invalidRequest without schema messages for a shape mismatch', async () => {
  await expectInvalid(await post('{"name":7}'));
});
