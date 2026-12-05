import { createMiddleware } from 'hono/factory';
import { type AccessRole, canRead } from '../access/item-access';
import type { SignedInEnv } from './api-env';
import { fail } from './api-failure';

type ItemParam = { out: { param: { id: string } } };

export type ItemRole = (userId: string, itemId: string) => Promise<AccessRole | undefined>;

function roleGuard(role: ItemRole, admits: (found: AccessRole | undefined) => boolean) {
  return createMiddleware<SignedInEnv, string, ItemParam>(async (c, next) => {
    if (!admits(await role(c.var.user.id, c.req.valid('param').id))) return fail(c, 'notFound');
    await next();
  });
}

export function readableItem(role: ItemRole) {
  return roleGuard(role, canRead);
}

export function ownedItem(role: ItemRole) {
  return roleGuard(role, (found) => found === 'owner');
}
