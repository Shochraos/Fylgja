import type { ApiReason } from '../../../backend/src/http/api-reasons';

// The only user-facing text for an API failure: a fixed sentence per reason
// code that the routes the app calls can return (`failureResponses` in
// backend/src/http/*-routes.ts). Server text is never shown.

export const genericFailureMessage = 'Something went wrong. Try again.';

const messages: Partial<Record<ApiReason, string>> = {
  signInRequired: 'Your session has ended. Sign in again.',
  passwordChangeRequired: 'Change your password to continue.',
  invalidRequest: 'The app sent something the server could not read. Reload the page and try again.',
  originRejected: 'The server does not accept requests from this address. Open the app at its usual address.',
  setupClosed: 'The first admin account already exists. Sign in instead.',
  registrationClosed: 'New accounts cannot be created here. Ask an admin to create one for you.',
  usernameInvalid: 'Use 3 to 64 characters: lowercase letters, digits, dots, dashes or underscores.',
  passwordInvalid: 'Use a password of 12 to 256 characters.',
  displayNameInvalid: 'Enter a name of up to 100 characters.',
  usernameTaken: 'This username is taken. Choose another one.',
  credentialsRejected: 'Wrong username or password.',
  accountDisabled: 'This account is turned off. Ask an admin for help.',
  tooManyAttempts: 'Too many attempts. Wait a few minutes and try again.',
  currentPasswordRejected: 'Your current password is not correct.',
  oidcNotConfigured: 'Single sign-on is not set up. Sign in with your username and password.',
  oidcDiscoveryFailed: 'The sign-in service could not be reached. Try again later.',
  oidcFlowInvalid: 'The sign-in expired or was started in another window. Try again.',
  oidcRejected: 'The sign-in service did not confirm your sign-in. Try again.',
  identityInUse: 'This sign-in account is already linked to another user.',
  lastSignInMethod: 'Keep at least one way to sign in. Set a password first.',
  photoInvalid: 'Choose a PNG or JPG of at most 2 MB.',
  photoTooLarge: 'Choose a PNG or JPG of at most 2 MB.',
  notFound: 'This no longer exists. Reload the page.',
  bankUnsupported: 'Finance Tracker can connect to ING only.',
  labelInvalid: 'Enter a name of up to 100 characters.',
  credentialsInvalid: 'Enter the login name (up to 30 characters) and the PIN (up to 128 characters) as you use them at the bank.',
  loginDuplicate: 'You already added a bank with this login name. Use Change login on that bank instead.',
  loginLimitReached: 'You can add up to 20 banks. Remove one you no longer use first.',
  runInProgress: 'This bank is syncing right now. Try again when it has finished.',
  syncRunning: 'The live check is using this bank login. Try again when it has finished.',
  recoveryFailed: 'The interrupted sync could not be closed. Try again in a moment.',
};

/** The fixed user text for `reason`; any unknown value gets the generic text. */
export function messageFor(reason: string): string {
  return Object.hasOwn(messages, reason) ? (messages[reason as ApiReason] ?? genericFailureMessage) : genericFailureMessage;
}
