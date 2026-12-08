import { expect, test } from 'bun:test';
import { accountKindOf, accountKinds } from '../../src/banking/account-kind';

test('the account kinds are checking, savings and credit card', () => {
  expect([...accountKinds]).toEqual(['checking', 'savings', 'creditCard']);
});

test('a value outside the account kinds has no kind', () => {
  expect(accountKinds.map(accountKindOf)).toEqual([...accountKinds]);
  expect(['depot', 'loan', 'Checking', '', null, undefined, 1].map(accountKindOf)).toEqual(Array(7).fill(null));
});
