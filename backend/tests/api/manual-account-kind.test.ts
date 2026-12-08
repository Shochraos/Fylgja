import { expect, test } from 'bun:test';
import { manualAccountKindOf, manualAccountKinds } from '../../src/manual-accounts/manual-account-kind';

test('the manual account kinds are checking, savings, securities, credit card and cash', () => {
  expect([...manualAccountKinds]).toEqual(['checking', 'savings', 'securities', 'creditCard', 'cash']);
});

test('each manual account kind reads as itself', () => {
  expect(manualAccountKinds.map(manualAccountKindOf)).toEqual([...manualAccountKinds]);
});

test('a value outside the manual account kinds has no kind', () => {
  expect(['other', 'Checking', null, 1].map(manualAccountKindOf)).toEqual([null, null, null, null]);
});
