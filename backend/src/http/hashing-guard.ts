import { createMiddleware } from 'hono/factory';
import type { HashingSlots } from '../auth/hashing-slots';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';

export function hashingGuard(slots: HashingSlots) {
  return createMiddleware<ApiEnv>(async (c, next) => {
    if (!slots.tryTake()) return fail(c, 'tooManyAttempts');
    try {
      await next();
    } finally {
      slots.release();
    }
  });
}
