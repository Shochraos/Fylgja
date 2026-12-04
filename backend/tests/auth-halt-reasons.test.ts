import { expect, test } from 'bun:test';
import { haltsAuthentication } from '../src/banking/auth-halt-reasons';
import { loginScopedResult } from '../src/banking/fints/ing-read-result';
import { failureReasons } from '../src/banking/fints/types';

test('only login refusals halt authentication', () => {
  expect(failureReasons.filter(haltsAuthentication).sort()).toEqual(['initializationRefused', 'loginRejected', 'loginReplyUnreadable']);
});

test.each(['approvalRequired', 'transportFailed', 'depotInvalid', 'unexpectedError'] as const)(
  '%p does not halt authentication',
  (reason) => {
    expect(haltsAuthentication(reason)).toBe(false);
  },
);

test.each([...failureReasons])('the ING reader marks %p as a login rejection exactly when it halts authentication', (reason) => {
  const result = loginScopedResult(reason);
  expect(result.kind === 'failed' && result.authRejected).toBe(haltsAuthentication(reason));
});
