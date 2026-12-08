import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { writeFailures, writeGuards } from '../../src/http/write-guards';

const host = 'localhost:8080';
const origin = `http://${host}`;
const json = { host, origin, 'content-type': 'application/json' };

function guarded(publicUrl: URL | undefined = undefined): Hono {
  const echo = async (c: { req: { raw: Request } }) => new Response(await c.req.raw.text());
  return new Hono()
    .get('/x', writeGuards(publicUrl), (c) => c.text('read'))
    .post('/x', writeGuards(publicUrl), (c) => echo(c))
    .put('/x', writeGuards(publicUrl), (c) => echo(c))
    .delete('/x', writeGuards(publicUrl), (c) => echo(c));
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: reason });
}

function streamed(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 4096) controller.enqueue(bytes.subarray(offset, offset + 4096));
      controller.close();
    },
  });
}

test('reads pass without origin or content type', async () => {
  const response = await guarded().request('/x', { headers: { host } });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('read');
});

test('a write without an allowed origin answers 403 originRejected', async () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    await expectFailure(
      await guarded().request('/x', { method, body: '{}', headers: { host, 'content-type': 'application/json' } }),
      403,
      'originRejected',
    );
    const evil = { ...json, origin: 'http://evil.test' };
    await expectFailure(await guarded().request('/x', { method, body: '{}', headers: evil }), 403, 'originRejected');
  }
});

test('the public URL decides the allowed origin when set', async () => {
  const app = guarded(new URL('https://money.example.org'));
  await expectFailure(await app.request('/x', { method: 'POST', body: '{}', headers: json }), 403, 'originRejected');
  const ok = await app.request('/x', { method: 'POST', body: '{}', headers: { ...json, origin: 'https://money.example.org' } });
  expect(ok.status).toBe(200);
});

test('the origin is checked before the content type', async () => {
  const headers = { host, origin: 'http://evil.test', 'content-type': 'text/plain' };
  await expectFailure(await guarded().request('/x', { method: 'POST', body: '{}', headers }), 403, 'originRejected');
});

test('a write needs a JSON content type, even without a body', async () => {
  await expectFailure(await guarded().request('/x', { method: 'DELETE', headers: { host, origin } }), 400, 'invalidRequest');
  const plain = { host, origin, 'content-type': 'text/plain' };
  await expectFailure(await guarded().request('/x', { method: 'POST', body: '{}', headers: plain }), 400, 'invalidRequest');
  expect((await guarded().request('/x', { method: 'DELETE', headers: json })).status).toBe(200);
});

test('a body of 64 KiB reaches the handler intact', async () => {
  const exact = `{"a":"${'x'.repeat(65_536 - 8)}"}`;
  expect(exact.length).toBe(65_536);
  const response = await guarded().request('/x', { method: 'POST', body: exact, headers: json });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(exact);
});

test('a body of 64 KiB + 1 answers 400 invalidRequest', async () => {
  const tooLarge = `{"a":"${'x'.repeat(65_536 - 7)}"}`;
  expect(tooLarge.length).toBe(65_537);
  await expectFailure(await guarded().request('/x', { method: 'POST', body: tooLarge, headers: json }), 400, 'invalidRequest');
});

test('a route may raise the body limit for itself only', async () => {
  const app = new Hono().put('/x', writeGuards(undefined, 100_000), async (c) => new Response(await c.req.raw.text()));
  const exact = `{"a":"${'x'.repeat(100_000 - 8)}"}`;
  const ok = await app.request('/x', { method: 'PUT', body: exact, headers: json });
  expect(ok.status).toBe(200);
  expect(await ok.text()).toBe(exact);
  await expectFailure(await app.request('/x', { method: 'PUT', body: `${exact} `, headers: json }), 400, 'invalidRequest');
  await expectFailure(await guarded().request('/x', { method: 'PUT', body: exact, headers: json }), 400, 'invalidRequest');
});

test('a streamed body is limited and stays readable for the handler', async () => {
  const exact = `{"a":"${'x'.repeat(65_536 - 8)}"}`;
  const init = { method: 'POST', headers: json, duplex: 'half' } as const;
  const ok = await guarded().request(new Request('http://localhost/x', { ...init, body: streamed(exact) }));
  expect(ok.status).toBe(200);
  expect(await ok.text()).toBe(exact);
  const tooLarge = new Request('http://localhost/x', { ...init, body: streamed(`${exact} `) });
  await expectFailure(await guarded().request(tooLarge), 400, 'invalidRequest');
});

test('the write failures are exactly the reasons the guards answer', async () => {
  const plain = await guarded().request('/x', { method: 'POST', body: '{}', headers: { ...json, 'content-type': 'text/plain' } });
  const foreign = await guarded().request('/x', { method: 'POST', body: '{}', headers: { ...json, origin: 'http://evil.test' } });
  const reasons = [(await plain.json()) as { error: string }, (await foreign.json()) as { error: string }].map((body) => body.error);
  expect(reasons).toEqual([...writeFailures]);
});
