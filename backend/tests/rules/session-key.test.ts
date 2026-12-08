import { expect, test } from 'bun:test';
import { openText, sealText } from '../../src/crypto/sealed-text';
import { deriveSessionKey, sessionKeyDerivation } from '../../src/crypto/session-key';

const associatedData = 'session-key-test-associated-data';
const passphrase = 'fixture session passphrase';

async function derivedKey(text: string): Promise<CryptoKey> {
  const key = await deriveSessionKey(text);
  if (typeof key === 'string') throw new Error(key);
  return key;
}

test('a missing or empty passphrase is missing', async () => {
  expect(await deriveSessionKey(undefined)).toBe('sessionKeyMissing');
  expect(await deriveSessionKey('')).toBe('sessionKeyMissing');
});

test('a passphrase shorter than 20 or longer than 1024 code points is invalid', async () => {
  expect(await deriveSessionKey('a'.repeat(19))).toBe('sessionKeyInvalid');
  expect(await deriveSessionKey('a'.repeat(1025))).toBe('sessionKeyInvalid');
});

test('a passphrase of 20 or 1024 code points gives a key', async () => {
  expect(await deriveSessionKey('a'.repeat(20))).toBeInstanceOf(CryptoKey);
  expect(await deriveSessionKey('a'.repeat(1024))).toBeInstanceOf(CryptoKey);
});

test('astral characters count as one code point each', async () => {
  expect(await deriveSessionKey('💶'.repeat(20))).toBeInstanceOf(CryptoKey);
  expect(await deriveSessionKey('💶'.repeat(19))).toBe('sessionKeyInvalid');
});

test('a passphrase with a lone surrogate is invalid', async () => {
  expect(await deriveSessionKey(`${'a'.repeat(19)}\uD800`)).toBe('sessionKeyInvalid');
  expect(await deriveSessionKey(`${'a'.repeat(12)}\uDC00${'a'.repeat(12)}`)).toBe('sessionKeyInvalid');
});

test('a fixed passphrase opens a frozen sealed text', async () => {
  const key = await derivedKey('known answer passphrase for tests');
  const sealed = new Uint8Array(Buffer.from('ASczQ7kwq7hxPoxtYLMUR6Q2eQJRNxmAABi56olKdLQEsv+Kjvi8X3I=', 'base64'));
  expect(await openText(key, 'session-key-known-answer', sealed)).toEqual({ kind: 'opened', text: 'known answer' });
});

test('the passphrase is used as is, without trimming', async () => {
  const spaced = '  spaced passphrase value  ';
  const sealed = await sealText(await derivedKey(spaced), associatedData, 'fixture-text');
  expect(await openText(await derivedKey(spaced.trim()), associatedData, sealed)).toEqual({ kind: 'undecryptable' });
});

test('the same passphrase derives the same key', async () => {
  const sealed = await sealText(await derivedKey(passphrase), associatedData, 'fixture-text');
  expect(await openText(await derivedKey(passphrase), associatedData, sealed)).toEqual({ kind: 'opened', text: 'fixture-text' });
});

test('different passphrases derive different keys', async () => {
  const sealed = await sealText(await derivedKey(passphrase), associatedData, 'fixture-text');
  expect(await openText(await derivedKey(`${passphrase}!`), associatedData, sealed)).toEqual({ kind: 'undecryptable' });
});

test('a base64 key text is a passphrase, not raw key bytes', async () => {
  const base64Text = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
  expect(base64Text).toHaveLength(44);
  const rawKey = await crypto.subtle.importKey('raw', Buffer.from(base64Text, 'base64'), { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
  const sealed = await sealText(rawKey, associatedData, 'fixture-text');
  expect(await openText(await derivedKey(base64Text), associatedData, sealed)).toEqual({ kind: 'undecryptable' });
});

test('the derived key is a non-extractable AES-GCM key for encrypt and decrypt', async () => {
  const key = await derivedKey(passphrase);
  expect(key.extractable).toBe(false);
  expect(key.algorithm.name).toBe('AES-GCM');
  expect([...key.usages].sort()).toEqual(['decrypt', 'encrypt']);
});

test('the derivation parameters are fixed', () => {
  expect(sessionKeyDerivation).toEqual({
    algorithm: 'argon2id',
    nonce: 'finance-tracker-session-key-v1',
    parallelism: 4,
    memory: 65536,
    passes: 3,
    tagLength: 32,
  });
});
