import { isUnknownArray, requireValid, ValidationError } from './checks';
import { ingFinTsUrl } from './ing-transport';

export interface SessionOwner {
  readonly loginKey: string;
  readonly userId: string;
  readonly productId: string;
}

const tokenVersion = 2;
const maxTokenLength = 160;

export function isValidSystemId(value: unknown): value is string {
  return typeof value === 'string' && value !== '0' && /^[\x21-\x7e]{1,30}$/.test(value);
}

function sessionBinding(owner: SessionOwner, systemId: string): string {
  return new Bun.CryptoHasher('sha256')
    .update(JSON.stringify([ingFinTsUrl, owner.loginKey, owner.userId, owner.productId, systemId]))
    .digest('hex');
}

export function sessionToken(owner: SessionOwner, systemId: string): string {
  return JSON.stringify([tokenVersion, systemId, sessionBinding(owner, systemId)]);
}

export function restoredSystemId(owner: SessionOwner, session: unknown): string {
  if (session === undefined) return '0';
  requireValid(typeof session === 'string' && session.length <= maxTokenLength, 'invalidSession');
  let token: unknown;
  try {
    token = JSON.parse(session);
  } catch {
    throw new ValidationError('invalidSession');
  }
  requireValid(isUnknownArray(token) && token.length === 3 && token[0] === tokenVersion, 'invalidSession');
  const systemId = token[1];
  requireValid(isValidSystemId(systemId), 'invalidSession');
  requireValid(token[2] === sessionBinding(owner, systemId), 'invalidSession');
  return systemId;
}
