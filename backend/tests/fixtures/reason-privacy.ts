import { expect } from 'bun:test';
import { fakeExtraAccounts, fakeIng, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { failureReasons } from '../../src/banking/fints/types';

const privateValues = [
  privateCanary,
  fakeIng.pin,
  fakeIng.userId,
  fakeIng.iban,
  fakeIng.accountKey,
  fakeExtraAccounts.listed.iban,
  fakeExtraAccounts.discovered.iban,
  'Fixture shop',
  'Fixture refund',
  'Fixture merchant',
  'Fixture pending',
  'unique fixture transaction text',
  'unique fixture bank reference',
];

export function expectSafeDiagnostic(result: { readonly kind: string }) {
  expect(result.kind).not.toBe('complete');
  if ('reason' in result) {
    const reason = result.reason;
    expect(failureReasons.some((code) => code === reason)).toBe(true);
  } else {
    expect(['busy', 'authHalted']).toContain(result.kind);
  }
  const serialized = JSON.stringify(result);
  for (const value of privateValues) expect(serialized.includes(value)).toBe(false);
  expect(/\d|(?:HNHBK|HIKAZ|HICAZ):/.test(serialized)).toBe(false);
  return expect<unknown>(result);
}
