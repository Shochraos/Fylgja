import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { requestId } from 'hono/request-id';
import type { ApiEnv } from '../../src/http/api-env';
import { responseHeaders } from '../../src/http/response-headers';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function app(): Hono<ApiEnv> {
  return new Hono<ApiEnv>()
    .use(requestId({ headerName: '' }))
    .use(responseHeaders)
    .get('/raw', () => new Response('x', { headers: { 'cache-control': 'max-age=60' } }))
    .get('/json', (c) => c.json({ ok: true }));
}

test('every response gets no-store and a fresh request ID', async () => {
  const seen = new Set<string>();
  for (const path of ['/raw', '/json', '/missing']) {
    const response = await app().request(path, { headers: { 'x-request-id': 'client-chosen-id' } });
    expect(response.headers.get('cache-control')).toBe('no-store');
    const id = response.headers.get('x-request-id') ?? '';
    expect(id).toMatch(uuid);
    seen.add(id);
  }
  expect(seen.size).toBe(3);
});
