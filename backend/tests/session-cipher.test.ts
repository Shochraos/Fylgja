import { expect, test } from 'bun:test';
import { openSession, parseSessionKey, sealSession } from '../src/storage/session-cipher';

const keyText = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64');

async function key(): Promise<CryptoKey> {
  const parsed = await parseSessionKey(keyText(32));
  if (!parsed) throw new Error('no key');
  return parsed;
}

test('a 32-byte base64 key parses and round-trips a session', async () => {
  const sessionKey = await key();
  const sealed = await sealSession(sessionKey, 'fixture-session');
  expect(await openSession(sessionKey, sealed)).toBe('fixture-session');
});

test('missing, malformed or wrong-length keys give undefined', async () => {
  for (const text of [undefined, '', 'not base64!', keyText(16), keyText(31), keyText(33), keyText(64), ` ${keyText(32)}`]) {
    expect(await parseSessionKey(text)).toBeUndefined();
  }
});

test('the session text does not appear in the sealed bytes', async () => {
  const sealed = await sealSession(await key(), 'fixture-session-secret');
  expect(Buffer.from(sealed).includes('fixture-session-secret')).toBe(false);
});

test('two seals of the same text differ', async () => {
  const sessionKey = await key();
  const first = await sealSession(sessionKey, 'fixture-session');
  const second = await sealSession(sessionKey, 'fixture-session');
  expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
});

test('tampered, truncated or foreign-key ciphertexts give undefined', async () => {
  const sessionKey = await key();
  const sealed = await sealSession(sessionKey, 'fixture-session');
  for (let index = 0; index < sealed.length; index++) {
    const tampered = sealed.slice();
    tampered[index] = (tampered[index] ?? 0) ^ 1;
    expect(await openSession(sessionKey, tampered)).toBeUndefined();
  }
  expect(await openSession(sessionKey, sealed.slice(0, sealed.length - 1))).toBeUndefined();
  expect(await openSession(sessionKey, new Uint8Array())).toBeUndefined();
  expect(await openSession(await key(), sealed)).toBeUndefined();
});
