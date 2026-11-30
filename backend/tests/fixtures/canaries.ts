import { expect } from 'bun:test';
import { fakeIng, privateCanary } from '../../src/banking/fints/fake-ing-bank';

export const canaries = [fakeIng.pin, fakeIng.userId, fakeIng.iban, fakeIng.productId, privateCanary, '-1234'];

export function expectNoCanaries(stdout: string, stderr: string): void {
  for (const canary of canaries) {
    expect(stdout.includes(canary)).toBe(false);
    expect(stderr.includes(canary)).toBe(false);
  }
}
