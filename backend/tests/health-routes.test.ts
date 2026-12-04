import { expect, test } from 'bun:test';
import { healthRoutes } from '../src/http/health-routes';

test('declares GET /api/health as public', () => {
  expect(healthRoutes.map((spec) => `${spec.access} ${spec.method} ${spec.path}`)).toEqual(['public GET /api/health']);
});
