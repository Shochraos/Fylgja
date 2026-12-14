import type { FailureReason } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';

/** Where a form shows a failed submission: under the field it names, or above the form when `field` is null. */
export interface FormFailure<F extends string> {
  readonly field: F | null;
  readonly message: string;
}

/** Places the message for `reason` under the field `fields` names for it, else above the form. */
export function formFailure<F extends string>(reason: FailureReason, fields: Partial<Record<FailureReason, F>>): FormFailure<F> {
  return { field: fields[reason] ?? null, message: messageFor(reason) };
}

/** The message for `field`, if the failure belongs to it. */
export function fieldMessage<F extends string>(failure: FormFailure<F> | undefined, field: F): string | undefined {
  return failure?.field === field ? failure.message : undefined;
}

/** The message for the alert above the form, if the failure belongs to no field. */
export function formMessage<F extends string>(failure: FormFailure<F> | undefined): string | undefined {
  return failure?.field === null ? failure.message : undefined;
}

/** The text a form field submitted, or an empty string. */
export function submittedText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}
