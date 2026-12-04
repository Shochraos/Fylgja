import { createHash, randomBytes } from 'node:crypto';

const tokenBytes = 32;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

function digest(token: string): Uint8Array {
  return new Uint8Array(createHash('sha256').update(token, 'utf8').digest());
}

export function newSessionToken(): { readonly token: string; readonly hash: Uint8Array } {
  const token = randomBytes(tokenBytes).toString('base64url');
  return { token, hash: digest(token) };
}

export function hashSessionToken(token: string): Uint8Array | undefined {
  return tokenPattern.test(token) ? digest(token) : undefined;
}
