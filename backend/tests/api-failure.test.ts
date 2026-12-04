import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { fail } from '../src/http/api-failure';
import { apiReasonStatus, apiReasons } from '../src/http/api-reasons';

test('answers every reason with its status and a JSON error body', async () => {
  for (const reason of apiReasons) {
    const app = new Hono().get('/', (c) => fail(c, reason));
    const response = await app.request('/');
    expect(response.status).toBe(apiReasonStatus[reason]);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await response.text()).toBe(`{"error":"${reason}"}`);
  }
});
