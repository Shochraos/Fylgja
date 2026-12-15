import type { ManualKind } from './account-kinds';
import { isBankLabel } from './bank-label';
import type { NewManualAccount } from './manual-banks';

// A manual account as its form holds it before saving, and the rules the API
// applies to it (backend/src/manual-accounts/manual-input.ts): a display name
// of 1 to 100 characters, one of the five kinds, a currency of three capital
// letters.

export interface AccountDraft {
  readonly displayName: string;
  readonly kind: ManualKind;
  readonly currency: string;
}

export interface DraftErrors {
  readonly displayName?: string;
  readonly currency?: string;
}

export const newAccountDraft: AccountDraft = { displayName: '', kind: 'checking', currency: 'EUR' };

const currencyCode = /^[A-Z]{3}$/;

/** What the form must fix before the draft can be sent; empty when nothing. */
export function draftErrorsOf(draft: AccountDraft): DraftErrors {
  return {
    ...(isBankLabel(draft.displayName.trim()) ? {} : { displayName: 'Enter a name of up to 100 characters.' }),
    ...(currencyCode.test(draft.currency) ? {} : { currency: 'Enter a currency code of three letters, such as EUR.' }),
  };
}

export function hasDraftErrors(errors: DraftErrors): boolean {
  return errors.displayName !== undefined || errors.currency !== undefined;
}

export function newAccountOf(draft: AccountDraft): NewManualAccount {
  return { displayName: draft.displayName.trim(), kind: draft.kind, currency: draft.currency };
}
