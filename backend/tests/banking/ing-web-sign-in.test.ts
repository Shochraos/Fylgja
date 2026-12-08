import { expect, test } from 'bun:test';
import { ingWebSignInRule } from '../../src/banking/fints/ing-web-sign-in';

test('ING rule is 90 days with a 7 day warning and cannot change', () => {
  expect(ingWebSignInRule).toEqual({ intervalDays: 90, warnDays: 7 });
  expect(Object.isFrozen(ingWebSignInRule)).toBe(true);
});
