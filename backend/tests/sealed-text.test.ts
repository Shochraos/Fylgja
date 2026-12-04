import { expect, test } from 'bun:test';
import { openText, parseSecretKey, sealText } from '../src/crypto/sealed-text';

const account = 'cipher-test-account';
const keyText = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64');

async function key(): Promise<CryptoKey> {
  const parsed = await parseSecretKey(keyText(32));
  if (!parsed) throw new Error('no key');
  return parsed;
}

test('a 32-byte base64 key parses and round-trips a session', async () => {
  const sessionKey = await key();
  const sealed = await sealText(sessionKey, account, 'fixture-session');
  expect(await openText(sessionKey, account, sealed)).toEqual({ kind: 'opened', text: 'fixture-session' });
});

test('the layout is version byte 1, a 12-byte nonce, then ciphertext and a 16-byte tag', async () => {
  const sealed = await sealText(await key(), account, 'fixture-session');
  expect(sealed[0]).toBe(1);
  expect(sealed.length).toBe(1 + 12 + 'fixture-session'.length + 16);
});

test('a session sealed for one account does not open for another', async () => {
  const sessionKey = await key();
  const sealed = await sealText(sessionKey, account, 'fixture-session');
  expect(await openText(sessionKey, account, sealed)).toEqual({ kind: 'opened', text: 'fixture-session' });
  expect(await openText(sessionKey, 'another-account', sealed)).toEqual({ kind: 'undecryptable' });
  expect(await openText(sessionKey, `${account} `, sealed)).toEqual({ kind: 'undecryptable' });
});

test('missing, malformed or wrong-length keys give undefined', async () => {
  for (const text of [undefined, '', 'not base64!', keyText(16), keyText(31), keyText(33), keyText(64), ` ${keyText(32)}`]) {
    expect(await parseSecretKey(text)).toBeUndefined();
  }
});

test('the session text does not appear in the sealed bytes', async () => {
  const sealed = await sealText(await key(), account, 'fixture-session-secret');
  expect(Buffer.from(sealed).includes('fixture-session-secret')).toBe(false);
});

test('two seals of the same text differ', async () => {
  const sessionKey = await key();
  const first = await sealText(sessionKey, account, 'fixture-session');
  const second = await sealText(sessionKey, account, 'fixture-session');
  expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
});

test('tampered, truncated or foreign-key version-1 ciphertexts are undecryptable', async () => {
  const sessionKey = await key();
  const sealed = await sealText(sessionKey, account, 'fixture-session');
  for (let index = 1; index < sealed.length; index++) {
    const tampered = sealed.slice();
    tampered[index] = (tampered[index] ?? 0) ^ 1;
    expect(await openText(sessionKey, account, tampered)).toEqual({ kind: 'undecryptable' });
  }
  expect(await openText(sessionKey, account, sealed.slice(0, sealed.length - 1))).toEqual({ kind: 'undecryptable' });
  expect(await openText(sessionKey, account, sealed.slice(0, 1 + 12 + 15))).toEqual({ kind: 'undecryptable' });
  expect(await openText(sessionKey, account, Uint8Array.of(1))).toEqual({ kind: 'undecryptable' });
  expect(await openText(await key(), account, sealed)).toEqual({ kind: 'undecryptable' });
});

test('a flipped tag byte is undecryptable', async () => {
  const sessionKey = await key();
  const sealed = await sealText(sessionKey, account, 'fixture-session');
  const tampered = sealed.slice();
  tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0x80;
  expect(await openText(sessionKey, account, tampered)).toEqual({ kind: 'undecryptable' });
});

test('invalid UTF-8 under a valid seal is undecryptable', async () => {
  const sessionKey = await key();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(account) },
      sessionKey,
      Uint8Array.of(0xff, 0xfe),
    ),
  );
  expect(await openText(sessionKey, account, Uint8Array.of(1, ...iv, ...body))).toEqual({ kind: 'undecryptable' });
});

test('any version byte other than 1 is an unknown format, even when short', async () => {
  const sessionKey = await key();
  const sealed = await sealText(sessionKey, account, 'fixture-session');
  for (const version of [0, 2, 255]) {
    const other = sealed.slice();
    other[0] = version;
    expect(await openText(sessionKey, account, other)).toEqual({ kind: 'unknownFormat' });
  }
  expect(await openText(sessionKey, account, Uint8Array.of(2))).toEqual({ kind: 'unknownFormat' });
});

test('an empty buffer has no version byte and is undecryptable', async () => {
  expect(await openText(await key(), account, new Uint8Array())).toEqual({ kind: 'undecryptable' });
});

test('opens text sealed by the earlier session cipher byte for byte', async () => {
  const goldenKey = await parseSecretKey('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=');
  if (!goldenKey) throw new Error('no key');
  const sealed = new Uint8Array(Buffer.from('ASzh1Su04QYVP79yegS38f2A1dGX9a1ilS52D0FzsE97UQbXHIF+Uky8E5lTAA==', 'base64'));
  expect(await openText(goldenKey, 'golden-associated-data', sealed)).toEqual({ kind: 'opened', text: 'golden plain text' });
  expect(await openText(goldenKey, 'other-associated-data', sealed)).toEqual({ kind: 'undecryptable' });
});
