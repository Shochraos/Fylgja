import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import type { AccessRole } from '../../src/access/item-access';
import type { UserRecord } from '../../src/auth/auth-store';
import type { SignedInEnv } from '../../src/http/api-env';
import { notFoundParam } from '../../src/http/item-param';
import { type ItemRole, ownedItem, readableItem } from '../../src/http/item-role-guards';

const createdAt = new Date('2026-12-01T00:00:00.000Z');
const user: UserRecord = {
  id: '00000000-0000-4000-8000-000000000001',
  username: 'alice',
  displayName: 'Alice',
  passwordHash: null,
  isAdmin: false,
  disabled: false,
  mustChangePassword: false,
  createdAt,
  passwordChangedAt: null,
};

function itemApp(
  role: AccessRole | undefined,
  asked: string[],
  guard: (itemRole: ItemRole) => ReturnType<typeof readableItem> = readableItem,
): Hono<SignedInEnv> {
  const signIn = createMiddleware<SignedInEnv>(async (c, next) => {
    c.set('user', user);
    c.set('session', { id: 's', userId: user.id, createdAt, lastSeenAt: createdAt });
    await next();
  });
  const readable = guard(async (userId, itemId) => {
    asked.push(`${userId} ${itemId}`);
    return role;
  });
  return new Hono<SignedInEnv>().get('/items/:id', signIn, notFoundParam(z.object({ id: z.string() })), readable, (c) =>
    c.json({ id: c.req.valid('param').id }, 200),
  );
}

test('an owner and a viewer reach the handler', async () => {
  for (const role of ['owner', 'viewer'] as const) {
    const asked: string[] = [];
    const response = await itemApp(role, asked).request('/items/item-1');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: 'item-1' });
    expect(asked).toEqual([`${user.id} item-1`]);
  }
});

test('a user without a role gets 404 notFound', async () => {
  const response = await itemApp(undefined, []).request('/items/item-1');
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'notFound' });
});

test('only an owner reaches a handler behind the owner guard; a viewer and a stranger get 404 notFound', async () => {
  const answers: string[] = [];
  for (const role of ['owner', 'viewer', undefined] as const) {
    const asked: string[] = [];
    const response = await itemApp(role, asked, ownedItem).request('/items/item-1');
    answers.push(`${role} ${response.status} ${await response.text()}`);
    expect(asked).toEqual([`${user.id} item-1`]);
  }
  expect(answers).toEqual(['owner 200 {"id":"item-1"}', 'viewer 404 {"error":"notFound"}', 'undefined 404 {"error":"notFound"}']);
});
