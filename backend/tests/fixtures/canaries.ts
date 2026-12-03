import { expect } from 'bun:test';
import { fakeExtraAccounts, fakeIng, privateCanary } from '../../src/banking/fints/fake-ing-bank';

export const canaries = [
  fakeIng.pin,
  fakeIng.userId,
  fakeIng.iban,
  fakeExtraAccounts.listed.iban,
  fakeExtraAccounts.discovered.iban,
  fakeExtraAccounts.depot.iban,
  fakeIng.productId,
  privateCanary,
  '-1234',
];

export function expectNoCanaries(stdout: string, stderr: string): void {
  for (const canary of canaries) {
    expect(stdout.includes(canary)).toBe(false);
    expect(stderr.includes(canary)).toBe(false);
  }
}

export function expectPrivateOutput(stdout: string, stderr: string): void {
  expectNoCanaries(stdout, stderr);
  for (const identifier of ['INGFAKE', 'FAKE-ING-SYSTEM']) {
    expect(stdout).not.toContain(identifier);
    expect(stderr).not.toContain(identifier);
  }
}
