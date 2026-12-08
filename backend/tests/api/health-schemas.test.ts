import { expect, test } from 'bun:test';
import { healthResponse } from '../../src/http/health-schemas';

test('the health response is exactly ok true', () => {
  expect(healthResponse.parse({ ok: true })).toEqual({ ok: true });
  for (const body of [{ ok: false }, { ok: 'true' }, {}, null]) expect(healthResponse.safeParse(body).success).toBe(false);
});
