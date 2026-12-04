export type HintedReason = 'accountKeyMismatch' | 'sessionUnreadable' | 'sessionFormatUnknown' | 'stateUnreadable';

export const reasonHints: Readonly<Record<HintedReason, string>> = {
  accountKeyMismatch:
    'The saved account does not match FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN.',
  sessionUnreadable:
    'The saved FinTS session could not be decrypted. If the previous FINANCE_TRACKER_SESSION_KEY cannot be restored, run reset-auth, then try again.',
  sessionFormatUnknown:
    'The saved FinTS session was written by a newer version of this app or is damaged. Update the app; if it is already current, run reset-auth --discard-session. Nothing was changed.',
  stateUnreadable: 'The saved sync state could not be read. If this repeats, restore the database from your latest backup.',
};

export const depotSaveHints: Readonly<Record<HintedReason, string>> = {
  ...reasonHints,
  accountKeyMismatch:
    'The saved depot does not match FINANCE_TRACKER_DEPOTS. Keep each depot name with the depot number it was first saved with.',
};

function isHintedReason(reason: string | undefined): reason is HintedReason {
  return reason !== undefined && Object.hasOwn(reasonHints, reason);
}

export function hintFor(hints: Readonly<Record<HintedReason, string>>, reason: string | undefined): string | undefined {
  return isHintedReason(reason) ? hints[reason] : undefined;
}
