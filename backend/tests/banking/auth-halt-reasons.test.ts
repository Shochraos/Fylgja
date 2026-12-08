import { expect, test } from 'bun:test';
import { haltsAuthentication } from '../../src/banking/fints/auth-halt-reasons';
import { failureReasons } from '../../src/banking/fints/types';

test('only login refusals halt authentication', () => {
  expect(failureReasons.filter(haltsAuthentication).sort()).toEqual(['initializationRefused', 'loginRejected', 'loginReplyUnreadable']);
});

test.each(['approvalRequired', 'transportFailed', 'depotInvalid', 'unexpectedError'] as const)(
  '%p does not halt authentication',
  (reason) => {
    expect(haltsAuthentication(reason)).toBe(false);
  },
);
