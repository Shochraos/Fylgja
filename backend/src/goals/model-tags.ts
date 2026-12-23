import type { LabelledAnswers } from '../payments/booking-question';
import type { RuleCandidate, RuleTag } from './goal-rule';
import { mayTag, type ReadyGoal } from './tagging-places';

/** Below this confidence a booking stays without a tag. */
const leastConfidence = 0.7;

/** The tags that the model's likeliest answers give. An answer for a goal that may not take the booking gives none. */
export function modelTags(ready: readonly ReadyGoal[], asked: readonly RuleCandidate[], answers: LabelledAnswers): readonly RuleTag[] {
  const byGoal = new Map(ready.map((each) => [each.goal.id, each]));
  return asked.flatMap((booking) => {
    const answer = answers.get(booking.id);
    if (answer === undefined || answer.confidence < leastConfidence) return [];
    const found = byGoal.get(answer.label);
    return found !== undefined && mayTag(found, booking) ? [{ bookingId: booking.id, goalId: found.goal.id }] : [];
  });
}
