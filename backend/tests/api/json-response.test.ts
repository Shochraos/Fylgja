import { expect, test } from 'bun:test';
import { failure } from '../../src/http/json-response';
import { createServerApp } from '../../src/http/server-app';
import { withOfflineContext } from '../fixtures/api-routes';

test('builds a failure with the reason status, JSON and no-store', async () => {
  const response = await failure('tooManyAttempts');
  expect(response.status).toBe(429);
  expect(await response.text()).toBe('{"error":"tooManyAttempts"}');
  expect(response.headers.get('content-type')).toBe('application/json');
  expect(response.headers.get('cache-control')).toBe('no-store');
});

test('a failure carries the same static headers as the app, without a request ID', async () => {
  const health = await withOfflineContext((context) => createServerApp(context, { accessLog: () => undefined }).request('/api/health'));
  const appHeaders: Record<string, unknown> = Object.fromEntries(
    Object.entries(health.headers.toJSON()).filter(([name]) => name !== 'x-request-id'),
  );
  const response = await failure('internalError');
  expect(response.status).toBe(500);
  expect(response.headers.toJSON() as Record<string, unknown>).toEqual(appHeaders);
  expect(response.headers.get('x-request-id')).toBeNull();
});
