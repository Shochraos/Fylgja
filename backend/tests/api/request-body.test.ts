import { expect, test } from 'bun:test';
import { readJsonBody } from '../../src/http/request-body';

function post(body: BodyInit | null, contentType: string | undefined): Request {
  const headers: Record<string, string> = contentType === undefined ? {} : { 'content-type': contentType };
  return new Request('http://localhost/api/x', { method: 'POST', body, headers });
}

test('reads a JSON object', async () => {
  expect(await readJsonBody(post('{"a":1,"b":"c"}', 'application/json'))).toEqual({ a: 1, b: 'c' });
  expect(await readJsonBody(post('{}', 'application/json; charset=utf-8'))).toEqual({});
});

test('refuses other content types', async () => {
  expect(await readJsonBody(post('{}', 'text/plain'))).toBe('invalidRequest');
  expect(await readJsonBody(post('{}', undefined))).toBe('invalidRequest');
  expect(await readJsonBody(post('{}', 'application/jsonx'))).toBe('invalidRequest');
  expect(await readJsonBody(post('{}', 'Application/JSON'))).toEqual({});
});

test('refuses bodies that are not one JSON object', async () => {
  for (const body of ['', '[]', 'null', '1', '"x"', '{', '{"a":1}x']) {
    expect(await readJsonBody(post(body, 'application/json'))).toBe('invalidRequest');
  }
  expect(await readJsonBody(post(new Uint8Array([0x7b, 0xff, 0x7d]), 'application/json'))).toBe('invalidRequest');
});

test('accepts 64 KiB and refuses one byte more', async () => {
  const exact = `{"a":"${'x'.repeat(65_536 - 8)}"}`;
  expect(exact.length).toBe(65_536);
  expect(await readJsonBody(post(exact, 'application/json'))).toEqual({ a: 'x'.repeat(65_536 - 8) });
  expect(await readJsonBody(post(`${exact} `, 'application/json'))).toBe('invalidRequest');
});

test('takes a larger limit for one route and refuses one byte more', async () => {
  const exact = `{"a":"${'x'.repeat(100_000 - 8)}"}`;
  expect(await readJsonBody(post(exact, 'application/json'), 100_000)).toEqual({ a: 'x'.repeat(100_000 - 8) });
  expect(await readJsonBody(post(`${exact} `, 'application/json'), 100_000)).toBe('invalidRequest');
  const declared = new Request('http://localhost/api/x', {
    method: 'POST',
    body: exact,
    headers: { 'content-type': 'application/json', 'content-length': '100001' },
  });
  expect(await readJsonBody(declared, 100_000)).toBe('invalidRequest');
});

test('refuses an oversized stream without a length', async () => {
  const chunk = new Uint8Array(16_384).fill(0x20);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 1;
      if (sent > 10) controller.close();
      else controller.enqueue(chunk);
    },
  });
  expect(await readJsonBody(post(stream, 'application/json'))).toBe('invalidRequest');
});
