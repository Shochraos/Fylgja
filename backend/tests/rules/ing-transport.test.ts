import { expect, spyOn, test } from 'bun:test';
import { fakeIng, fakeNow, fakeWindow } from '../../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../../src/banking/fints/ing-reader';
import { createIngTransport } from '../../src/banking/fints/ing-transport';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';

const endpoint = 'https://fints.ing.de/fints/';
const canary = 'SYNTHETIC_PRIVATE_HTTPS_CANARY';

async function expectSanitizedFailure(attempt: Promise<string>) {
  const result = await attempt.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(result).toBeInstanceOf(Error);
  expect(String(result)).not.toContain(canary);
  expect(result).toEqual(expect.objectContaining({ reason: 'transportFailed' }));
  expect(result).not.toHaveProperty('cause');
}

test('posts a Base64-wrapped Latin-1 request to the exact ING endpoint', async () => {
  const transport = createIngTransport(async (url, init) => {
    expect(url).toBe(endpoint);
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('content-type')).toBe('text/plain');
    expect(init.body).toBe('5ydAJw==');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return new Response('6SBP\r\nSw==');
  });
  await expect(transport(endpoint, "ç'@'")).resolves.toBe('é OK');
});

test.each([
  ['https://fints.ing.de/fints', "request'"],
  ['https://fints.ing.de.invalid/fints/', "request'"],
  ['https://fints.ing.de/fints/?foo', "request'"],
  ['http://fints.ing.de/fints/', "request'"],
  [endpoint, 'request😀'],
  [endpoint, 'x'.repeat(256 * 1024 + 1)],
  [endpoint, ''],
])('does not send invalid endpoint or request case %#', async (url, wire) => {
  let sent = false;
  const transport = createIngTransport(async () => {
    sent = true;
    return new Response('VGVzdA==');
  });
  await expectSanitizedFailure(transport(url, wire));
  expect(sent).toBe(false);
});

test.each([301, 401, 500])('does not retry or disclose an HTTP %i response', async (status) => {
  let calls = 0;
  const transport = createIngTransport(async () => {
    calls++;
    return new Response(canary, { status, headers: { Location: `https://invalid.example/${canary}` } });
  });
  await expectSanitizedFailure(transport(endpoint, canary));
  expect(calls).toBe(1);
});

test.each(['', '   \r\n', 'QQ===', 'QR==', 'Q!Q=', 'QQ', `${canary}==`])('rejects malformed Base64 case %#', async (reply) => {
  const transport = createIngTransport(async () => new Response(reply));
  await expectSanitizedFailure(transport(endpoint, canary));
});

function oversizedStream(cancel?: () => void) {
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024).fill(65));
    },
    cancel() {
      cancel?.();
    },
  });
}

function oversizedDecodedReply() {
  return new Response(Buffer.alloc(4 * 1024 * 1024 + 1, 65).toString('base64'));
}

test('cancels an oversized stream even without a Content-Length header', async () => {
  let canceled = false;
  const transport = createIngTransport(
    async () =>
      new Response(
        oversizedStream(() => {
          canceled = true;
        }),
      ),
  );
  await expectSanitizedFailure(transport(endpoint, canary));
  expect(canceled).toBe(true);
});

test('rejects a decoded response above the wire limit', async () => {
  const transport = createIngTransport(async () => oversizedDecodedReply());
  await expectSanitizedFailure(transport(endpoint, canary));
});

test.each([
  ['oversized Content-Length', () => new Response('QQ==', { headers: { 'Content-Length': '6000000' } })],
  ['oversized stream', () => new Response(oversizedStream())],
  ['invalid Base64 characters', () => new Response('Q!Q=')],
  ['invalid Base64 length', () => new Response('QQ')],
  ['whitespace-only body', () => new Response(' \r\n')],
  ['non-canonical Base64', () => new Response('QR==')],
  ['empty decoded reply', () => new Response('====')],
  ['oversized decoded reply', oversizedDecodedReply],
] as const)('halts authentication on a rejected login body: %s', async (_name, reply) => {
  let calls = 0;
  const transport = createIngTransport(async () => {
    calls++;
    return reply();
  });
  const result = await createIngReader(fakeIng, transport, fakeNow)(fakeWindow);
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' });
  expect(calls).toBe(1);
});

test.each([
  ['non-OK status', () => new Response('Q!Q=', { status: 500 })],
  ['other OK status', () => new Response('Q!Q=', { status: 201 })],
  ['redirected response', () => Object.defineProperty(new Response('Q!Q='), 'redirected', { value: true })],
  ['empty body', () => new Response('')],
  ['absent body', () => new Response(null)],
  [
    'fetch rejection',
    () => {
      throw new Error(canary);
    },
  ],
] as const)('does not halt authentication on a transport failure: %s', async (_name, reply) => {
  const transport = createIngTransport(async () => reply());
  const result = await createIngReader(fakeIng, transport, fakeNow)(fakeWindow);
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', authRejected: false, reason: 'transportFailed' });
});

test('a login timeout after a partial body cancels the stream without halting authentication', async () => {
  const controller = new AbortController();
  const timeout = spyOn(AbortSignal, 'timeout').mockImplementationOnce(() => controller.signal);
  let canceled = false;
  try {
    const transport = createIngTransport(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              stream.enqueue(Uint8Array.of(81));
            },
            pull() {
              controller.abort(new Error(canary));
            },
            cancel() {
              canceled = true;
            },
          }),
        ),
    );
    const result = await createIngReader(fakeIng, transport, fakeNow)(fakeWindow);
    expectSafeDiagnostic(result).toEqual({ kind: 'failed', authRejected: false, reason: 'transportFailed' });
    expect(canceled).toBe(true);
  } finally {
    timeout.mockRestore();
  }
});

test('sanitizes a failure while reading the response body', async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error(canary));
    },
  });
  const transport = createIngTransport(async () => new Response(body));
  await expectSanitizedFailure(transport(endpoint, canary));
});

test('one exchange deadline covers a response that stops sending chunks', async () => {
  const timeout = spyOn(AbortSignal, 'timeout').mockImplementationOnce(() => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error(canary)), 10);
    return controller.signal;
  });
  try {
    let calls = 0;
    let canceled = false;
    const transport = createIngTransport(async () => {
      calls++;
      return new Response(
        new ReadableStream({
          cancel: () => {
            canceled = true;
          },
        }),
      );
    });
    await expectSanitizedFailure(transport(endpoint, canary));
    expect(calls).toBe(1);
    expect(canceled).toBe(true);
  } finally {
    timeout.mockRestore();
  }
});
