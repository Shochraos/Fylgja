import { expect, test } from 'bun:test';
import { manualAccountKinds } from '../../src/manual-accounts/manual-account-kind';
import { reportedPaidIn } from '../../src/manual-accounts/reported-paid-in';

test('a securities account reports its stored paid-in', () => {
  expect(reportedPaidIn('securities', 80n)).toBe(80n);
  expect(reportedPaidIn('securities', null)).toBeNull();
});

test('every other kind reports no paid-in, whatever is stored', () => {
  const others = manualAccountKinds.filter((kind) => kind !== 'securities');
  expect(others.map((kind) => reportedPaidIn(kind, 80n))).toEqual(others.map(() => null));
});
