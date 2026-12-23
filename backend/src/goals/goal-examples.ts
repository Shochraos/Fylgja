import { type LabelledExample, questionOf } from '../payments/booking-question';
import { type KeyedBooking, payeeKey, payeeName } from '../payments/payment-key';
import type { HandTag } from './goal-rule';
import { taggedPayments, type UntaggedBooking } from './tagged-payments';

/** The label of a booking that belongs to no goal. The labels of the others are goal IDs. */
export const noGoal = 'none';

/** Time and memory of the model grow with the examples. */
const maxExamples = 500;
const maxTaggedExamples = 250;

/** A payment that comes every month must not outweigh the goals that are paid less often. */
const maxWeight = 5;

export interface GoalExamples {
  readonly examples: readonly LabelledExample[];
  /** How many payees show the model what belongs to no goal. */
  readonly otherPayees: number;
}

/** The bookings with the same account, payee, texts and amount size. For a payee without a tag: all its bookings on the account that the user has not taken off a goal. */
interface Alike {
  readonly key: string;
  readonly label: string;
  count: number;
  /** The day of the newest one, and its ID where it has one. */
  age: string;
  newest: KeyedBooking;
}

function add(groups: Map<string, Alike>, key: string, label: string, booking: KeyedBooking, age: string): void {
  const group = groups.get(key);
  if (group === undefined) {
    groups.set(key, { key, label, count: 1, age, newest: booking });
    return;
  }
  group.count += 1;
  if (age <= group.age) return;
  group.age = age;
  group.newest = booking;
}

/** The booking's account, payee, texts and amount size. */
function detailKey(booking: KeyedBooking, payee: string): string {
  const { text, size } = questionOf(booking);
  return `${booking.accountId}|${payee}|${text}|${size}`;
}

function newestFirst(left: Alike, right: Alike): number {
  if (left.age === right.age) return left.key < right.key ? -1 : 1;
  return left.age < right.age ? 1 : -1;
}

function exampleOf({ newest, label, count }: Alike): LabelledExample {
  return { ...questionOf(newest), payee: payeeName(newest), label, weight: label === noGoal ? 1 : Math.min(count, maxWeight) };
}

/** What the model learns from, whatever order the bookings come in: the user's own tags, and bookings that belong to no goal. */
export function goalExamples(handTagged: readonly HandTag[], untagged: readonly UntaggedBooking[]): GoalExamples {
  const tagged = new Map<string, Alike>();
  for (const tag of handTagged) {
    const payee = payeeKey(tag);
    if (payee !== undefined) add(tagged, `${detailKey(tag, payee)}|${tag.goalId}`, tag.goalId, tag, tag.day);
  }
  const payments = taggedPayments(handTagged);
  const others = new Map<string, Alike>();
  const otherPayees = new Set<string>();
  for (const booking of untagged) {
    const payee = payeeKey(booking);
    if (payee === undefined || !payments.belongsToNone(booking, payee)) continue;
    otherPayees.add(payee);
    const alone = booking.takenOff || payments.hasPayee(payee);
    const key = alone ? detailKey(booking, payee) : `${booking.accountId}|${payee}`;
    add(others, `${key}|${noGoal}`, noGoal, booking, `${booking.day}|${booking.id}`);
  }
  const fromTags = [...tagged.values()].sort(newestFirst).slice(0, maxTaggedExamples);
  const fromOthers = [...others.values()].sort(newestFirst).slice(0, maxExamples - fromTags.length);
  const chosen = [...fromTags, ...fromOthers].sort((left, right) => (left.key < right.key ? -1 : 1));
  return { examples: chosen.map(exampleOf), otherPayees: otherPayees.size };
}
