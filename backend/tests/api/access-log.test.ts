import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { requestId } from 'hono/request-id';
import { accessLog, type LogWriter } from '../../src/http/access-log';
import type { ApiEnv } from '../../src/http/api-env';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const canary = 'ACCESS_LOG_CANARY';

function logged(writer?: LogWriter): { readonly app: Hono<ApiEnv>; readonly lines: string[] } {
  const lines: string[] = [];
  const items = new Hono<ApiEnv>().post('/items/:id', async (c) => c.json({ size: (await c.req.text()).length }, 201));
  const app = new Hono<ApiEnv>()
    .use(requestId({ headerName: '' }))
    .use(accessLog(writer ?? ((line) => lines.push(line))))
    .get('/api/health', (c) => c.json({ ok: true }))
    .route('/api', items);
  return { app, lines };
}

test('writes method, route pattern, status, duration and request ID', async () => {
  const { app, lines } = logged();
  await app.request('/api/health');
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(new RegExp(`^GET /api/health 200 \\d+ms ${uuid}\\n$`));
});

test('an unmatched request logs the pattern -', async () => {
  const { app, lines } = logged();
  await app.request('/nowhere');
  expect(lines[0]).toMatch(new RegExp(`^GET - 404 \\d+ms ${uuid}\\n$`));
});

test('an unknown method is logged as OTHER', async () => {
  const { app, lines } = logged();
  await app.request('/api/health', { method: 'PROPFIND' });
  expect(lines[0]).toMatch(new RegExp(`^OTHER - 404 \\d+ms ${uuid}\\n$`));
});

test('canaries in path, query, headers and body never reach the log', async () => {
  const { app, lines } = logged();
  const headers = { cookie: `ft_session=${canary}`, 'x-note': canary, 'x-request-id': canary, 'content-type': 'application/json' };
  const response = await app.request(`/api/items/${canary}?code=${canary}`, { method: 'POST', body: `{"p":"${canary}"}`, headers });
  expect(response.status).toBe(201);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(new RegExp(`^POST /api/items/:id 201 \\d+ms ${uuid}\\n$`));
  expect(lines.join('').includes(canary)).toBe(false);
});

test('a failing writer never changes the response and reports only the request ID', async () => {
  const { app } = logged(() => {
    throw new Error(canary);
  });
  const original = process.stderr.write;
  let captured = '';
  process.stderr.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
    return true;
  }) as typeof process.stderr.write;
  const responses: Response[] = [];
  try {
    responses.push(await app.request('/api/items/1', { method: 'POST', body: '{}' }));
    responses.push(await app.request('/nowhere'));
  } finally {
    process.stderr.write = original;
  }
  expect(responses.map((response) => response.status)).toEqual([201, 404]);
  expect(await responses[0]?.json()).toEqual({ size: 2 });
  expect(captured).toMatch(new RegExp(`^Access log write failed: ${uuid}\\nAccess log write failed: ${uuid}\\n$`));
  expect(captured.includes(canary)).toBe(false);
});
