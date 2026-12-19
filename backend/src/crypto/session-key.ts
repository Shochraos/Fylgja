import { argon2 } from 'node:crypto';

export type SessionKeyProblem = 'sessionKeyMissing' | 'sessionKeyInvalid';

export const sessionKeyDerivation = Object.freeze({
  algorithm: 'argon2id',
  // The salt of the key that seals every stored secret. It keeps the product's
  // former name on purpose: another value derives another key, and no stored
  // bank login, FinTS session or OIDC client secret would open again.
  nonce: 'finance-tracker-session-key-v1',
  parallelism: 4,
  memory: 65536,
  passes: 3,
  tagLength: 32,
} as const);

const minimumCodePoints = 20;
const maximumCodePoints = 1024;
const loneSurrogate = /\p{Surrogate}/u;

function hasValidLength(passphrase: string): boolean {
  const codePoints = [...passphrase].length;
  return codePoints >= minimumCodePoints && codePoints <= maximumCodePoints;
}

function argon2idBytes(message: Buffer): Promise<NonSharedBuffer> {
  const { algorithm, nonce, ...cost } = sessionKeyDerivation;
  return new Promise((resolve, reject) => {
    argon2(algorithm, { message, nonce: Buffer.from(nonce, 'ascii'), ...cost }, (error, bytes) => (error ? reject(error) : resolve(bytes)));
  });
}

async function importAesGcmKey(derived: NonSharedBuffer): Promise<CryptoKey> {
  try {
    return await crypto.subtle.importKey('raw', derived, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  } finally {
    derived.fill(0);
  }
}

export async function deriveSessionKey(passphrase: string | undefined): Promise<CryptoKey | SessionKeyProblem> {
  if (!passphrase) return 'sessionKeyMissing';
  if (loneSurrogate.test(passphrase) || !hasValidLength(passphrase)) return 'sessionKeyInvalid';
  const message = Buffer.from(passphrase, 'utf8');
  try {
    return await importAesGcmKey(await argon2idBytes(message));
  } finally {
    message.fill(0);
  }
}
