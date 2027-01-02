import type { ApiReason } from '../../../backend/src/http/api-reasons';

// The only user-facing text for an API failure: a fixed sentence per reason
// code that the routes the app calls can return (`failureResponses` in
// backend/src/http/*-routes.ts). Server text is never shown.

export const genericFailureMessage = 'Something went wrong. Try again.';

const messages: Partial<Record<ApiReason, string>> = {
  signInRequired: 'Your session has ended. Sign in again.',
  adminRequired: 'Only admins can do this.',
  passwordChangeRequired: 'Change your password to continue.',
  invalidRequest: 'The app sent something the server could not read. Reload the page and try again.',
  originRejected: 'The server does not accept requests from this address. Open the app at its usual address.',
  setupClosed: 'The first admin account already exists. Sign in instead.',
  registrationClosed: 'Registration is closed. Ask an admin to open it.',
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
  bankUnsupported: 'Fylgja can connect to ING only.',
  labelInvalid: 'Enter a name of up to 100 characters.',
  credentialsInvalid: 'Enter the login name (up to 30 characters) and the PIN (up to 128 characters) as you use them at the bank.',
  loginDuplicate: 'You already added a bank with this login name. Use Change login on that bank instead.',
  loginLimitReached: 'You can add up to 20 banks. Remove one you no longer use first.',
  runInProgress: 'This bank is syncing right now. Try again when it has finished.',
  syncRunning: 'A sync or another change is using this bank login. Try again in a moment.',
  lastAdmin: 'Keep at least one enabled admin. Make another user an admin first.',
  selfAction: 'You cannot do this to your own account.',
  publicUrlMissing: 'Single sign-on needs PUBLIC_URL in .env. Set it and restart the app.',
  settingsWriteFailed: 'The settings file could not be saved, so nothing changed. Check that the app can write config.yaml.',
  recoveryFailed: 'The interrupted sync could not be closed. Try again in a moment.',
  notInListing: 'ING no longer lists this. Close this window and choose accounts again.',
  entryUnsupported: "Fylgja can't read this account yet.",
  trackLimitReached: 'A bank login can track up to 10 accounts and 10 depots. Stop tracking one first.',
  alreadyTracked: 'You already track this through another bank login.',
  kindRequired: 'Choose what kind of account this is.',
  kindInvalid: 'Choose one of the listed kinds.',
  nameInvalid: 'Enter a name of up to 100 characters.',
  currencyInvalid: 'Enter a currency code of three capital letters, such as EUR.',
  amountInvalid: 'An amount was not accepted. Check the amounts and try again.',
  dayInvalid: 'Choose a day between 1 Jan 1900 and today.',
  manualLimitReached: 'You can have up to 20 manual banks and 50 manual accounts, each with up to 2000 balances.',
  categoryNameInvalid: 'Use a name of 1 to 100 characters, without tabs or line breaks.',
  categoryNameTaken: 'You already have a category with this name.',
  colourInvalid: 'Enter a hex colour, for example #3b82f6.',
  categoryBuiltIn: 'Transfer cannot be changed.',
  categoryLimitReached: 'You already have 100 categories. Delete one to add another.',
  eventLimitReached: 'You can plan up to 200 events. Delete one to add another.',
  goalLimitReached: 'You can have up to 50 goals. Delete one to add another.',
  goalMismatch: 'This booking does not fit the goal.',
  importUnreadable: "Fylgja can't read this file. Use the CSV export from ING online banking.",
  importAccountMismatch: 'This file belongs to a different account.',
  importCurrencyMismatch: 'This file uses a different currency than the account.',
  importFormatUnsupported: 'Fylgja can only import ING exports so far.',
  importTooLarge: 'This file is too large. Export a shorter period.',
  importGap: "The file doesn't reach the history already stored. Export a period that ends today.",
  importBalanceMismatch: "The balances in this file don't match the stored bookings. Nothing was imported.",
  importFailed: "The import couldn't be saved. Nothing was imported.",
};

/** The fixed user text for `reason`; any unknown value gets the generic text. */
export function messageFor(reason: string): string {
  return Object.hasOwn(messages, reason) ? (messages[reason as ApiReason] ?? genericFailureMessage) : genericFailureMessage;
}
