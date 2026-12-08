import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { z } from 'zod';
import { notFoundParam } from '../../src/http/item-param';

const app = new Hono().get('/items/:id', notFoundParam(z.object({ id: z.guid() })), (c) => c.json({ id: c.req.valid('param').id }, 200));

test('a valid parameter reaches the handler', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const response = await app.request(`/items/${id}`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id });
});

test('an invalid parameter answers 404 notFound, never 400', async () => {
  for (const id of ['not-a-uuid', '1', '00000000-0000-4000-8000-00000000000g']) {
    const response = await app.request(`/items/${id}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'notFound' });
  }
});
