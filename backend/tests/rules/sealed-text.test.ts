import { expect, test } from 'bun:test';
import { openText, sealText } from '../../src/crypto/sealed-text';
import { newKey } from '../fixtures/postgres-store';

const associatedData = 'cipher-test-associated-data';

function goldenKey(): Promise<CryptoKey> {
  const bytes = Uint8Array.from({ length: 32 }, (_, index) => index);
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

test('seals as version byte 1, a fresh 12-byte nonce, ciphertext and a 16-byte tag, and opens again', async () => {
  const secretKey = await newKey();
  const sealed = await sealText(secretKey, associatedData, 'fixture-plain-secret');
  expect(sealed[0]).toBe(1);
  expect(sealed.length).toBe(1 + 12 + 'fixture-plain-secret'.length + 16);
  expect(Buffer.from(sealed).includes('fixture-plain-secret')).toBe(false);
  expect(await openText(secretKey, associatedData, sealed)).toEqual({ kind: 'opened', text: 'fixture-plain-secret' });
  const again = await sealText(secretKey, associatedData, 'fixture-plain-secret');
  expect(Buffer.from(again).equals(Buffer.from(sealed))).toBe(false);
});

test('a text sealed with one associated data does not open with another', async () => {
  const secretKey = await newKey();
  const sealed = await sealText(secretKey, associatedData, 'fixture-text');
  expect(await openText(secretKey, associatedData, sealed)).toEqual({ kind: 'opened', text: 'fixture-text' });
  expect(await openText(secretKey, 'other-associated-data', sealed)).toEqual({ kind: 'undecryptable' });
  expect(await openText(secretKey, `${associatedData} `, sealed)).toEqual({ kind: 'undecryptable' });
});

test('tampered, truncated, empty or foreign-key version-1 ciphertexts are undecryptable', async () => {
  const secretKey = await newKey();
  const sealed = await sealText(secretKey, associatedData, 'fixture-text');
  for (let index = 1; index < sealed.length; index++) {
    const tampered = sealed.slice();
    tampered[index] = (tampered[index] ?? 0) ^ 1;
    expect(await openText(secretKey, associatedData, tampered)).toEqual({ kind: 'undecryptable' });
  }
  expect(await openText(secretKey, associatedData, sealed.slice(0, sealed.length - 1))).toEqual({ kind: 'undecryptable' });
  expect(await openText(secretKey, associatedData, sealed.slice(0, 1 + 12 + 15))).toEqual({ kind: 'undecryptable' });
  expect(await openText(secretKey, associatedData, Uint8Array.of(1))).toEqual({ kind: 'undecryptable' });
  expect(await openText(await newKey(), associatedData, sealed)).toEqual({ kind: 'undecryptable' });
  const flippedTag = sealed.slice();
  flippedTag[flippedTag.length - 1] = (flippedTag[flippedTag.length - 1] ?? 0) ^ 0x80;
  expect(await openText(secretKey, associatedData, flippedTag)).toEqual({ kind: 'undecryptable' });
  expect(await openText(secretKey, associatedData, new Uint8Array())).toEqual({ kind: 'undecryptable' });
});

test('invalid UTF-8 under a valid seal is undecryptable', async () => {
  const secretKey = await newKey();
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
  const secretKey = await newKey();
  const sealed = await sealText(secretKey, associatedData, 'fixture-text');
  for (const version of [0, 2, 255]) {
    const other = sealed.slice();
    other[0] = version;
    expect(await openText(secretKey, associatedData, other)).toEqual({ kind: 'unknownFormat' });
  }
  expect(await openText(secretKey, associatedData, Uint8Array.of(2))).toEqual({ kind: 'unknownFormat' });
});

test('opens frozen ASCII and multi-byte vectors byte for byte', async () => {
  const frozenKey = await goldenKey();
  const ascii = new Uint8Array(Buffer.from('ASzh1Su04QYVP79yegS38f2A1dGX9a1ilS52D0FzsE97UQbXHIF+Uky8E5lTAA==', 'base64'));
  expect(await openText(frozenKey, 'golden-associated-data', ascii)).toEqual({ kind: 'opened', text: 'golden plain text' });
  expect(await openText(frozenKey, 'other-associated-data', ascii)).toEqual({ kind: 'undecryptable' });
  const sealed = new Uint8Array(
    Buffer.from('ARYEq4QmxvxDerGOdqlzZMPGMt49TYSg3RTXeox3XZfgWtZdPdYySOvpnvvadxFaiE6y0l0r3vnnSOR7ly/G1+/caQQLnw==', 'base64'),
  );
  const golden = 'zugehörige Daten · 关联数据 🔐';
  expect(await openText(frozenKey, golden, sealed)).toEqual({ kind: 'opened', text: 'Geheimtext äöü ß · 秘密 · 🗝️' });
  expect(await openText(frozenKey, golden.normalize('NFD'), sealed)).toEqual({ kind: 'undecryptable' });
});
