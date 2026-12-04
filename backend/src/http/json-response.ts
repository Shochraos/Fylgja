import { type ApiReason, apiReasonStatus } from './api-reasons';

function encodeBigint(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

export function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  const merged = new Headers(headers);
  merged.set('content-type', 'application/json; charset=utf-8');
  merged.set('cache-control', 'no-store');
  return new Response(JSON.stringify(body, encodeBigint), { status, headers: merged });
}

export function noContent(headers?: HeadersInit): Response {
  const merged = new Headers(headers);
  merged.set('cache-control', 'no-store');
  return new Response(null, { status: 204, headers: merged });
}

export function failure(reason: ApiReason, headers?: HeadersInit): Response {
  return jsonResponse({ error: reason }, apiReasonStatus[reason], headers);
}
