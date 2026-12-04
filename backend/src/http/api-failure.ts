import type { Context } from 'hono';
import { type ApiReason, apiReasonStatus } from './api-reasons';

export function fail<R extends ApiReason>(c: Context, reason: R) {
  return c.json({ error: reason }, apiReasonStatus[reason]);
}
