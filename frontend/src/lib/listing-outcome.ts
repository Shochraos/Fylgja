import type { BankLogin } from './sync-state';

// How a bank login's last listing ended, for Choose accounts: done, or the
// fixed sentence for a listing that ended without a complete list. A listing
// ends with the results of a sync except `partial` (docs/banking-and-sync.md).

type RunResult = NonNullable<NonNullable<BankLogin['lastRun']>['result']>;

export type ListingOutcome = { readonly kind: 'listed' } | { readonly kind: 'notListed'; readonly message: string };

const notListedMessages: Readonly<Record<Exclude<RunResult, 'complete'>, string>> = {
  partial: 'ING did not list every account this time. Try again.',
  actionRequired: 'ING asked you to approve access. Sign in at ing.de or in the ING app, confirm what it asks for, then try again.',
  authHalted: 'ING refused the sign-in, so Finance Tracker stopped signing in with this login. Use Sign in to ING or Change login first.',
  recoveryRequired: 'An earlier sync of this login was interrupted. Use Recover on the bank first.',
  busy: 'The live check is using this bank login. Try again when it has finished.',
  failed: 'ING could not list your accounts this time. Try again.',
  credentialsMissing: 'Add the login name and PIN for this bank first.',
  credentialsUnreadable: 'The stored login name and PIN can no longer be read. Use Change login first.',
  bankAccessUnconfigured: 'The server is not set up to reach ING yet. Ask an admin to set it up.',
};

const unfinished = 'The listing stopped before it finished. Try again.';

/** How the login's last listing ended; a login whose last run was a sync counts as listed. */
export function listingOutcomeOf(login: BankLogin): ListingOutcome {
  const lastRun = login.lastRun;
  if (lastRun === null || lastRun.kind !== 'listing' || lastRun.result === 'complete') return { kind: 'listed' };
  return { kind: 'notListed', message: lastRun.result === null ? unfinished : notListedMessages[lastRun.result] };
}
