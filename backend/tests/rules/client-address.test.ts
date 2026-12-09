import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { ApiEnv } from '../../src/http/api-env';
import { clientAddress } from '../../src/http/client-address';
import { parseTrustedProxies } from '../../src/http/trusted-proxy';

const trusted = parseTrustedProxies('10.0.0.0/8') ?? [];

function app(): Hono<ApiEnv> {
  return new Hono<ApiEnv>().get('/ip', clientAddress(trusted), (c) => c.json({ ip: c.var.clientIp }));
}

test('without a bound server or a peer address the client address is unknown', async () => {
  expect(await (await app().request('/ip')).json()).toEqual({ ip: 'unknown' });
  const server = { requestIP: () => null };
  const env = { server: server as unknown as NonNullable<ApiEnv['Bindings']['server']> };
  expect(await (await app().request('/ip', {}, env)).json()).toEqual({ ip: 'unknown' });
});
