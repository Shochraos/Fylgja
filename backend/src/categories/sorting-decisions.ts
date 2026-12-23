import type { LabelledAnswers } from '../payments/booking-question';
import { type PayeeBooking, payeeKey } from '../payments/payment-key';
import type { SortedPayees } from './sorted-payees';
import type { AutomaticSource } from './sorting-kinds';

/** A booking without a category; the run may only suggest one unless `maySet`. */
export interface OpenBooking extends PayeeBooking {
  readonly id: string;
  readonly maySet: boolean;
}

/** The model's category per booking ID, and the confidences from which on it may set or suggest; null means never. */
export interface ModelAnswers {
  readonly limits: { readonly set: number | null; readonly suggest: number | null };
  readonly answers: LabelledAnswers;
}

export interface SortingDecisions {
  readonly set: readonly { readonly bookingId: string; readonly categoryId: string; readonly source: AutomaticSource }[];
  readonly suggested: readonly { readonly bookingId: string; readonly categoryId: string }[];
}

interface Finding {
  readonly categoryId: string;
  readonly source: AutomaticSource;
  /** Whether it is sure enough to set, and not only to suggest. */
  readonly sure: boolean;
}

function reaches(confidence: number, limit: number | null): boolean {
  return limit !== null && confidence >= limit;
}

function findingOf(
  booking: OpenBooking,
  payees: SortedPayees,
  model: ModelAnswers | undefined,
  transferId: string | undefined,
): Finding | undefined {
  const payee = payeeKey(booking);
  const known = payee === undefined ? undefined : payees.categoryOf(payee);
  if (known !== undefined) return { categoryId: known, source: 'payee', sure: true };
  const answer = model?.answers.get(booking.id);
  if (model === undefined || answer === undefined) return undefined;
  const { label, confidence } = answer;
  const sure = reaches(confidence, model.limits.set) && label !== transferId;
  if (!sure && !reaches(confidence, model.limits.suggest)) return undefined;
  return { categoryId: label, source: 'model', sure };
}

/** Sorts by known payees first and by the model for the rest. The model never sets the built-in Transfer. */
export function sortingDecisions(
  open: readonly OpenBooking[],
  payees: SortedPayees,
  model: ModelAnswers | undefined,
  transferId: string | undefined,
): SortingDecisions {
  const set: SortingDecisions['set'][number][] = [];
  const suggested: SortingDecisions['suggested'][number][] = [];
  for (const booking of open) {
    const found = findingOf(booking, payees, model, transferId);
    if (found === undefined) continue;
    const { categoryId, source, sure } = found;
    if (sure && booking.maySet) set.push({ bookingId: booking.id, categoryId, source });
    else suggested.push({ bookingId: booking.id, categoryId });
  }
  return { set, suggested };
}
