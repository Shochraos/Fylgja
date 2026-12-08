import { expect, test } from 'bun:test';
import { manualLimits, maxAmountMagnitude } from '../../src/manual-accounts/manual-limits';

test('the manual limits are fixed', () => {
  expect(manualLimits).toEqual({ banksPerUser: 20, accountsPerUser: 50, entriesPerAccount: 2000, entriesPerBatch: 50 });
  expect(maxAmountMagnitude).toBe(1_000_000_000_000_000n);
});
