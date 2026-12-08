import { expect, test } from 'bun:test';
import { createHealthRoutes } from '../../src/http/health-routes';
import { routeKeys, servedRoutes } from '../fixtures/api-routes';

test('serves GET /api/health', async () => {
  expect(routeKeys(createHealthRoutes())).toEqual(['GET /']);
  expect(await servedRoutes()).toContain('GET /api/health');
});

test('answers ok without a session', async () => {
  const response = await createHealthRoutes().request('/');
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/json');
  expect(await response.json()).toEqual({ ok: true });
});
