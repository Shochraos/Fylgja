import type { ApiReason } from '../../../backend/src/http/api-reasons';

// Reads the reason code of an API failure. Every failure body is
// `{ "error": "<reason>" }` (backend/src/http/api-failure.ts); anything else,
// or a reason this build does not know, reads as `unknown`.

// Mirrors `apiReasons`; `satisfies` makes the typecheck fail when the backend
// adds or drops a reason.
const knownReasons = {
  signInRequired: true,
  adminRequired: true,
  passwordChangeRequired: true,
  originRejected: true,
  invalidRequest: true,
  notFound: true,
  methodNotAllowed: true,
  setupClosed: true,
  registrationClosed: true,
  usernameInvalid: true,
  passwordInvalid: true,
  usernameTaken: true,
  credentialsRejected: true,
  accountDisabled: true,
  tooManyAttempts: true,
  currentPasswordRejected: true,
  displayNameInvalid: true,
  lastAdmin: true,
  selfAction: true,
  syncRunning: true,
  oidcNotConfigured: true,
  oidcDiscoveryFailed: true,
  oidcFlowInvalid: true,
  oidcRejected: true,
  publicUrlMissing: true,
  identityInUse: true,
  lastSignInMethod: true,
  credentialsInvalid: true,
  labelInvalid: true,
  loginDuplicate: true,
  loginLimitReached: true,
  runInProgress: true,
  bankUnsupported: true,
  recoveryFailed: true,
  notInListing: true,
  entryUnsupported: true,
  trackLimitReached: true,
  alreadyTracked: true,
  kindRequired: true,
  kindInvalid: true,
  categoryNameInvalid: true,
  categoryNameTaken: true,
  colourInvalid: true,
  categoryBuiltIn: true,
  categoryLimitReached: true,
  nameInvalid: true,
  currencyInvalid: true,
  amountInvalid: true,
  dayInvalid: true,
  manualLimitReached: true,
  eventLimitReached: true,
  goalLimitReached: true,
  goalMismatch: true,
  userNotFound: true,
  alreadyShared: true,
  ibanTracked: true,
  holderAccess: true,
  shareLimitReached: true,
  settingsWriteFailed: true,
  photoInvalid: true,
  photoTooLarge: true,
  preferencesInvalid: true,
  viewOptionsInvalid: true,
  importFormatUnsupported: true,
  importUnreadable: true,
  importAccountMismatch: true,
  importCurrencyMismatch: true,
  importTooLarge: true,
  importGap: true,
  importBalanceMismatch: true,
  importFailed: true,
  internalError: true,
} as const satisfies Record<ApiReason, true>;

export type FailureReason = ApiReason | 'unknown';

function isApiReason(value: unknown): value is ApiReason {
  return typeof value === 'string' && Object.hasOwn(knownReasons, value);
}

/** What a failure read needs of a response; `hc` responses and plain `fetch` responses both fit. */
export type FailedResponse = Pick<Response, 'json'>;

/** The `reason` of a failed API response, or `unknown` when the body is not an API failure. */
export async function readReason(response: FailedResponse): Promise<FailureReason> {
  try {
    const body: unknown = await response.json();
    const reason = typeof body === 'object' && body !== null && 'error' in body ? body.error : undefined;
    return isApiReason(reason) ? reason : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** A failed API call; carries only the reason code, never server text. */
export class ApiError extends Error {
  readonly reason: FailureReason;

  constructor(reason: FailureReason) {
    super(`API request failed: ${reason}`);
    this.name = 'ApiError';
    this.reason = reason;
  }
}

/** The `ApiError` for a failed response. */
export async function apiError(response: FailedResponse): Promise<ApiError> {
  return new ApiError(await readReason(response));
}

/** The reason code of any error a query or mutation threw; network failures are `unknown`. */
export function reasonOf(error: unknown): FailureReason {
  return error instanceof ApiError ? error.reason : 'unknown';
}

const maximumRetries = 2;

/**
 * The retry rule of every query (the query client's default): retry only
 * failures that may pass on a second try (network errors and server errors),
 * never a refusal such as `signInRequired`, so the session handling reacts at once.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  const reason = reasonOf(error);
  return failureCount < maximumRetries && (reason === 'unknown' || reason === 'internalError');
}
