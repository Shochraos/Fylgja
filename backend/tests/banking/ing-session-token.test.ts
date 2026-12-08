import { expect, test } from 'bun:test';
import { failureReason } from '../../src/banking/fints/checks';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { ingBankCode } from '../../src/banking/fints/ing-account-match';
import { restoredSystemId, sessionToken } from '../../src/banking/fints/ing-session-token';
import { ingFinTsUrl } from '../../src/banking/fints/ing-transport';

const owner = { loginKey: ingBankCode, userId: fakeIng.userId, productId: fakeIng.productId };
const systemId = 'FAKE-ING-SYSTEM';
const reasonOf = (call: () => unknown) => {
  try {
    call();
    return 'accepted';
  } catch (error) {
    return failureReason(error);
  }
};
const binding = (fields: readonly string[]) => new Bun.CryptoHasher('sha256').update(JSON.stringify(fields)).digest('hex');

test('writes a version 2 token bound to URL, login key, user, product and system ID', () => {
  const token = sessionToken(owner, systemId);
  expect(JSON.parse(token)).toEqual([2, systemId, binding([ingFinTsUrl, ingBankCode, fakeIng.userId, fakeIng.productId, systemId])]);
  for (const privateValue of [fakeIng.userId, fakeIng.productId, fakeIng.pin, fakeIng.iban]) expect(token).not.toContain(privateValue);
});

test('restores the system ID of its own token and none without a token', () => {
  expect(restoredSystemId(owner, sessionToken(owner, systemId))).toBe(systemId);
  expect(restoredSystemId(owner, undefined)).toBe('0');
});

test.each([
  ['a version 1 token', JSON.stringify([1, systemId, binding([ingFinTsUrl, ingBankCode, fakeIng.userId, fakeIng.productId, systemId])])],
  ['another login key', sessionToken({ ...owner, loginKey: '12345678' }, systemId)],
  ['another user', sessionToken({ ...owner, userId: 'other-synthetic-user' }, systemId)],
  ['another product', sessionToken({ ...owner, productId: 'OTHER-SYNTHETIC-PRODUCT' }, systemId)],
  ['an altered system ID', sessionToken(owner, systemId).replace(systemId, 'ALTERED-SYSTEM')],
  ['the zero system ID', sessionToken(owner, '0')],
  ['an oversized token', 'x'.repeat(161)],
  ['text that is not JSON', 'not a token'],
  ['a number', 7],
] as const)('refuses %s', (_name, token) => {
  expect(reasonOf(() => restoredSystemId(owner, token))).toBe('invalidSession');
});
