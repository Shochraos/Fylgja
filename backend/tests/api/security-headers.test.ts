import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { securityHeaders } from '../../src/http/security-headers';

test('sets the H8 browser security headers and drops X-Powered-By', async () => {
  const app = new Hono().use(securityHeaders).get('/', () => new Response('raw', { headers: { 'x-powered-by': 'synthetic' } }));
  const response = await app.request('/');
  expect(response.headers.toJSON()).toEqual({
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'origin-agent-cluster': '?1',
    'referrer-policy': 'no-referrer',
    'strict-transport-security': 'max-age=15552000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'x-dns-prefetch-control': 'off',
    'x-download-options': 'noopen',
    'x-frame-options': 'DENY',
    'x-permitted-cross-domain-policies': 'none',
    'x-xss-protection': '0',
  });
});
