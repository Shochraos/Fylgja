import { ingBankCode } from '../banking/fints/ing-account-match';
import { ingWebSignInRule } from '../banking/fints/ing-web-sign-in';
import type { WebSignInRule } from '../banking/web-sign-in';

export function webSignInRuleFor(bankCode: string): WebSignInRule | undefined {
  return bankCode === ingBankCode ? ingWebSignInRule : undefined;
}
