import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { ApiEnv } from '../../src/http/api-env';
import { notFoundOrMethodNotAllowed } from '../../src/http/method-not-allowed';

function app(): Hono<ApiEnv> {
  const items = new Hono<ApiEnv>().get('/items/:id', (c) => c.json({ id: c.req.param('id') }));
  const root = new Hono<ApiEnv>()
    .use(async (_c, next) => {
      await next();
    })
    .post('/api/things', (c) => c.json({ ok: true }))
    .route('/api', items);
  root.notFound(notFoundOrMethodNotAllowed(root));
  return root;
}

async function expectReason(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: reason });
}

test('an unknown path answers 404 notFound', async () => {
  await expectReason(await app().request('/api/nothing'), 404, 'notFound');
  await expectReason(await app().request('/elsewhere', { method: 'POST' }), 404, 'notFound');
});

test('a known path with another method answers 405 methodNotAllowed', async () => {
  await expectReason(await app().request('/api/things'), 405, 'methodNotAllowed');
  await expectReason(await app().request('/api/things', { method: 'DELETE' }), 405, 'methodNotAllowed');
  await expectReason(await app().request('/api/items/abc', { method: 'PATCH' }), 405, 'methodNotAllowed');
  await expectReason(await app().request('/api/items/abc', { method: 'OPTIONS' }), 405, 'methodNotAllowed');
});

test('HEAD on a POST-only path answers 405 without a body', async () => {
  const response = await app().request('/api/things', { method: 'HEAD' });
  expect(response.status).toBe(405);
  expect(await response.text()).toBe('');
});

test('a registered route still answers', async () => {
  expect(await (await app().request('/api/items/abc')).json()).toEqual({ id: 'abc' });
});
