import type { FinTSTransport } from 'lib-fints';
import { ValidationError } from './checks';

export const ingFinTsUrl = 'https://fints.ing.de/fints/';

type FetchResponse = (url: string, init: RequestInit) => Promise<Response>;
const maxRequestBytes = 256 * 1024;
const maxReplyBytes = 4 * 1024 * 1024;
const maxEncodedReplyBytes = Math.ceil(maxReplyBytes / 3) * 4 + 64 * 1024;
const deadlineMs = 20_000;
const unreadableBodyErrors = new WeakSet<object>();

function exchangeFailure() {
  return new ValidationError('transportFailed');
}

export function isUnreadableIngBody(error: unknown): boolean {
  return typeof error === 'object' && error !== null && unreadableBodyErrors.has(error);
}

function rejectedBody(status: number): null {
  if (status !== 200) throw exchangeFailure();
  return null;
}

async function readWireResponse(response: Response, signal: AbortSignal): Promise<string | null> {
  const body = response.body;
  if (!body) throw exchangeFailure();

  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  let finished = false;
  try {
    signal.throwIfAborted();
    const declaredLength = response.headers.get('content-length');
    if (!response.ok || response.redirected) throw exchangeFailure();
    if (declaredLength !== null && Number(declaredLength) > maxEncodedReplyBytes) return rejectedBody(response.status);

    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxEncodedReplyBytes) return rejectedBody(response.status);
      chunks.push(chunk.value);
    }
    finished = true;
    if (size === 0) throw exchangeFailure();
    const encoded = Buffer.concat(chunks, size)
      .toString('latin1')
      .replace(/[\t\r\n ]/g, '');
    if (!encoded || encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded)) return rejectedBody(response.status);
    const reply = Buffer.from(encoded, 'base64');
    if (!reply.length || reply.length > maxReplyBytes || reply.toString('base64') !== encoded) return rejectedBody(response.status);
    return reply.toString('latin1');
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!finished) cancel();
    reader.releaseLock();
  }
}

export function createIngTransport(fetchResponse: FetchResponse = globalThis.fetch): FinTSTransport {
  return async (url, wire) => {
    if (url !== ingFinTsUrl || !wire || wire.length > maxRequestBytes || /[^\x00-\xff]/u.test(wire)) throw exchangeFailure();
    const signal = AbortSignal.timeout(deadlineMs);
    let abort: (() => void) | undefined;
    let reply: string | null;
    try {
      signal.throwIfAborted();
      const deadline = new Promise<never>((_, reject) => {
        abort = () => reject(exchangeFailure());
        signal.addEventListener('abort', abort, { once: true });
      });
      const request = fetchResponse(ingFinTsUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: Buffer.from(wire, 'latin1').toString('base64'),
        redirect: 'error',
        signal,
      }).then((response) => readWireResponse(response, signal));
      reply = await Promise.race([request, deadline]);
    } catch {
      throw exchangeFailure();
    } finally {
      if (abort) signal.removeEventListener('abort', abort);
    }
    if (reply === null) {
      const error = exchangeFailure();
      unreadableBodyErrors.add(error);
      throw error;
    }
    return reply;
  };
}
