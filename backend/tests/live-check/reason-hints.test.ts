import { expect, test } from 'bun:test';
import { depotSaveHints, hintFor, reasonHints } from '../../src/live-check/reason-hints';

test('depot saves replace only the account hint', () => {
  expect(depotSaveHints.accountKeyMismatch).toContain('FINANCE_TRACKER_DEPOTS');
  expect(depotSaveHints.accountKeyMismatch).not.toContain('FINANCE_TRACKER_ACCOUNTS');
  expect({ ...depotSaveHints, accountKeyMismatch: reasonHints.accountKeyMismatch }).toEqual(reasonHints);
});

test.each([undefined, 'deliveryFailed', 'toString', '__proto__'])('has no hint for %p', (reason) => {
  expect(hintFor(reasonHints, reason)).toBeUndefined();
  expect(hintFor(depotSaveHints, reason)).toBeUndefined();
});

test('names the hint for a hinted reason', () => {
  expect(hintFor(reasonHints, 'stateUnreadable')).toBe(reasonHints.stateUnreadable);
  expect(hintFor(depotSaveHints, 'accountKeyMismatch')).toBe(depotSaveHints.accountKeyMismatch);
});
