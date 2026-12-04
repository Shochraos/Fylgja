import { createMiddleware } from 'hono/factory';
import { type AccessRole, canRead } from '../access/item-access';
import type { SignedInEnv } from './api-env';
import { fail } from './api-failure';

export type ItemParam = { out: { param: { id: string } } };

export type ItemRole = (userId: string, itemId: string) => Promise<AccessRole | undefined>;

export function readableItem(role: ItemRole) {
  return createMiddleware<SignedInEnv, string, ItemParam>(async (c, next) => {
    if (!canRead(await role(c.var.user.id, c.req.valid('param').id))) return fail(c, 'notFound');
    await next();
  });
}
