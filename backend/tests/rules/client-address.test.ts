import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { ApiEnv } from '../../src/http/api-env';
import { clientAddress } from '../../src/http/client-address';
import { parseTrustedProxies } from '../../src/http/trusted-proxy';

const trusted = parseTrustedProxies('10.0.0.0/8') ?? [];

function app(): Hono<ApiEnv> {
  return new Hono<ApiEnv>().get('/ip', clientAddress(trusted), (c) => c.json({ ip: c.var.clientIp }));
}

function peer(address: string): ApiEnv['Bindings'] {
  const server = { requestIP: () => ({ address, family: 'IPv4', port: 40_000 }) };
  return { server: server as unknown as NonNullable<ApiEnv['Bindings']['server']> };
}

test('without a bound server the client address is unknown', async () => {
  expect(await (await app().request('/ip')).json()).toEqual({ ip: 'unknown' });
});

test('uses the peer address from the Bun server', async () => {
  const response = await app().request('/ip', { headers: { 'x-forwarded-for': '198.51.100.7' } }, peer('203.0.113.9'));
  expect(await response.json()).toEqual({ ip: '203.0.113.9' });
});

test('a trusted proxy hands over the right-most untrusted forwarded entry', async () => {
  const headers = { 'x-forwarded-for': '203.0.113.1, 198.51.100.7, 10.2.3.4' };
  const response = await app().request('/ip', { headers }, peer('10.0.0.1'));
  expect(await response.json()).toEqual({ ip: '198.51.100.7' });
});

test('a server without a peer address gives unknown', async () => {
  const server = { requestIP: () => null };
  const env = { server: server as unknown as NonNullable<ApiEnv['Bindings']['server']> };
  expect(await (await app().request('/ip', {}, env)).json()).toEqual({ ip: 'unknown' });
});
