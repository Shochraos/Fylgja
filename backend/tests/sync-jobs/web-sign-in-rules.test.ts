import { expect, test } from 'bun:test';
import { ingBankCode } from '../../src/banking/fints/ing-account-match';
import { ingWebSignInRule } from '../../src/banking/fints/ing-web-sign-in';
import { webSignInRuleFor } from '../../src/sync-jobs/web-sign-in-rules';

test('picks the ING rule for the ING bank code', () => {
  expect(webSignInRuleFor(ingBankCode)).toBe(ingWebSignInRule);
});

test('has no rule for other bank codes', () => {
  for (const code of ['12030000', '50010518', '', ' 50010517']) expect(webSignInRuleFor(code)).toBeUndefined();
});
