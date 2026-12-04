import { getConnInfo } from '@hono/bun';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { ApiEnv } from './api-env';
import { clientAddress as forwardedClientAddress, type ParsedCidr } from './trusted-proxy';

const unknownPeer = 'unknown';

function peerAddress(c: Context<ApiEnv>): string {
  if (c.env?.server === undefined) return unknownPeer;
  return getConnInfo(c).remote.address ?? unknownPeer;
}

export function clientAddress(trustedProxies: readonly ParsedCidr[]) {
  return createMiddleware<ApiEnv>(async (c, next) => {
    c.set('clientIp', forwardedClientAddress(peerAddress(c), c.req.header('x-forwarded-for') ?? null, trustedProxies));
    await next();
  });
}
