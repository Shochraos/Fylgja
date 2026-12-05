import { expect, test } from 'bun:test';
import { apiReasonStatus, apiReasons } from '../src/http/api-reasons';

test('lists the reasons in order', () => {
  expect([...apiReasons]).toEqual([
    'signInRequired',
    'adminRequired',
    'passwordChangeRequired',
    'originRejected',
    'invalidRequest',
    'notFound',
    'methodNotAllowed',
    'setupClosed',
    'registrationClosed',
    'usernameInvalid',
    'passwordInvalid',
    'usernameTaken',
    'credentialsRejected',
    'accountDisabled',
    'tooManyAttempts',
    'currentPasswordRejected',
    'displayNameInvalid',
    'lastAdmin',
    'selfAction',
    'syncRunning',
    'oidcNotConfigured',
    'oidcDiscoveryFailed',
    'oidcFlowInvalid',
    'oidcRejected',
    'publicUrlMissing',
    'identityInUse',
    'lastSignInMethod',
    'credentialsInvalid',
    'labelInvalid',
    'loginDuplicate',
    'runInProgress',
    'bankUnsupported',
    'recoveryFailed',
    'internalError',
  ]);
});

test('maps every reason to its status', () => {
  const byStatus = new Map<number, string[]>();
  for (const reason of apiReasons) byStatus.set(apiReasonStatus[reason], [...(byStatus.get(apiReasonStatus[reason]) ?? []), reason]);
  expect(Object.fromEntries(byStatus)).toEqual({
    401: ['signInRequired', 'credentialsRejected'],
    403: [
      'adminRequired',
      'passwordChangeRequired',
      'originRejected',
      'setupClosed',
      'registrationClosed',
      'accountDisabled',
      'lastAdmin',
      'selfAction',
      'oidcRejected',
    ],
    400: [
      'invalidRequest',
      'usernameInvalid',
      'passwordInvalid',
      'currentPasswordRejected',
      'displayNameInvalid',
      'oidcNotConfigured',
      'oidcFlowInvalid',
      'publicUrlMissing',
      'credentialsInvalid',
      'labelInvalid',
      'bankUnsupported',
    ],
    404: ['notFound'],
    405: ['methodNotAllowed'],
    409: ['usernameTaken', 'syncRunning', 'identityInUse', 'lastSignInMethod', 'loginDuplicate', 'runInProgress'],
    429: ['tooManyAttempts'],
    502: ['oidcDiscoveryFailed'],
    500: ['recoveryFailed', 'internalError'],
  });
});
