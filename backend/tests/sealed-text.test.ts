import { expect, test } from 'bun:test';
import { openText, parseSecretKey, sealText } from '../src/crypto/sealed-text';

const associatedData = 'cipher-test-associated-data';
const keyText = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64');

async function key(): Promise<CryptoKey> {
  const parsed = await parseSecretKey(keyText(32));
  if (!parsed) throw new Error('no key');
  return parsed;
}

test('a 32-byte base64 key parses and round-trips a text', async () => {
  const secretKey = await key();
  const sealed = await sealText(secretKey, associatedData, 'fixture-text');
  expect(await openText(secretKey, associatedData, sealed)).toEqual({ kind: 'opened', text: 'fixture-text' });
});

test('the layout is version byte 1, a 12-byte nonce, then ciphertext and a 16-byte tag', async () => {
  const sealed = await sealText(await key(), associatedData, 'fixture-text');
  expect(sealed[0]).toBe(1);
  expect(sealed.length).toBe(1 + 12 + 'fixture-text'.length + 16);
});

test('a text sealed with one associated data does not open with another', async () => {
  const secretKey = await key();
  const sealed = await sealText(secretKey, associatedData, 'fixture-text');
  expect(await openText(secretKey, associatedData, sealed)).toEqual({ kind: 'opened', text: 'fixture-text' });
  expect(await openText(secretKey, 'other-associated-data', sealed)).toEqual({ kind: 'undecryptable' });
  expect(await openText(secretKey, `${associatedData} `, sealed)).toEqual({ kind: 'undecryptable' });
});

test('missing, malformed or wrong-length keys give undefined', async () => {
  for (const text of [undefined, '', 'not base64!', keyText(16), keyText(31), keyText(33), keyText(64), ` ${keyText(32)}`]) {
    expect(await parseSecretKey(text)).toBeUndefined();
  }
});

test('the plain text does not appear in the sealed bytes', async () => {
  const sealed = await sealText(await key(), associatedData, 'fixture-plain-secret');
  expect(Buffer.from(sealed).includes('fixture-plain-secret')).toBe(false);
});

test('two seals of the same text differ', async () => {
  const secretKey = await key();
  const first = await sealText(secretKey, associatedData, 'fixture-text');
  const second = await sealText(secretKey, associatedData, 'fixture-text');
  expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
});

test('tampered, truncated or foreign-key version-1 ciphertexts are undecryptable', async () => {
  const secretKey = await key();
  const sealed = await sealText(secretKey, associatedData, 'fixture-text');
  for (let index = 1; index < sealed.length; index++) {
    const tampered = sealed.slice();
    tampered[index] = (tampered[index] ?? 0) ^ 1;
    expect(await openText(secretKey, associatedData, tampered)).toEqual({ kind: 'undecryptable' });
  }
  expect(await openText(secretKey, associatedData, sealed.slice(0, sealed.length - 1))).toEqual({ kind: 'undecryptable' });
  expect(await openText(secretKey, associatedData, sealed.slice(0, 1 + 12 + 15))).toEqual({ kind: 'undecryptable' });
  expect(await openText(secretKey, associatedData, Uint8Array.of(1))).toEqual({ kind: 'undecryptable' });
  expect(await openText(await key(), associatedData, sealed)).toEqual({ kind: 'undecryptable' });
});

test('a flipped tag byte is undecryptable', async () => {
  const secretKey = await key();
  const sealed = await sealText(secretKey, associatedData, 'fixture-text');
  const tampered = sealed.slice();
  tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0x80;
  expect(await openText(secretKey, associatedData, tampered)).toEqual({ kind: 'undecryptable' });
});

test('invalid UTF-8 under a valid seal is undecryptable', async () => {
  const secretKey = await key();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(associatedData) },
      secretKey,
      Uint8Array.of(0xff, 0xfe),
    ),
  );
  expect(await openText(secretKey, associatedData, Uint8Array.of(1, ...iv, ...body))).toEqual({ kind: 'undecryptable' });
});

test('any version byte other than 1 is an unknown format, even when short', async () => {
  const secretKey = await key();
  const sealed = await sealText(secretKey, associatedData, 'fixture-text');
  for (const version of [0, 2, 255]) {
    const other = sealed.slice();
    other[0] = version;
    expect(await openText(secretKey, associatedData, other)).toEqual({ kind: 'unknownFormat' });
  }
  expect(await openText(secretKey, associatedData, Uint8Array.of(2))).toEqual({ kind: 'unknownFormat' });
});

test('an empty buffer has no version byte and is undecryptable', async () => {
  expect(await openText(await key(), associatedData, new Uint8Array())).toEqual({ kind: 'undecryptable' });
});

test('opens a frozen ASCII vector byte for byte', async () => {
  const goldenKey = await parseSecretKey('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=');
  if (!goldenKey) throw new Error('no key');
  const sealed = new Uint8Array(Buffer.from('ASzh1Su04QYVP79yegS38f2A1dGX9a1ilS52D0FzsE97UQbXHIF+Uky8E5lTAA==', 'base64'));
  expect(await openText(goldenKey, 'golden-associated-data', sealed)).toEqual({ kind: 'opened', text: 'golden plain text' });
  expect(await openText(goldenKey, 'other-associated-data', sealed)).toEqual({ kind: 'undecryptable' });
});

test('opens a frozen vector with multi-byte associated data and plain text byte for byte', async () => {
  const goldenKey = await parseSecretKey('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=');
  if (!goldenKey) throw new Error('no key');
  const sealed = new Uint8Array(
    Buffer.from('ARYEq4QmxvxDerGOdqlzZMPGMt49TYSg3RTXeox3XZfgWtZdPdYySOvpnvvadxFaiE6y0l0r3vnnSOR7ly/G1+/caQQLnw==', 'base64'),
  );
  const golden = 'zugehörige Daten · 关联数据 🔐';
  expect(await openText(goldenKey, golden, sealed)).toEqual({ kind: 'opened', text: 'Geheimtext äöü ß · 秘密 · 🗝️' });
  expect(await openText(goldenKey, golden.normalize('NFD'), sealed)).toEqual({ kind: 'undecryptable' });
});
