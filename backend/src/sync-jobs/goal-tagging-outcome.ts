import { goalExamples } from '../goals/goal-examples';
import type { RuleTag } from '../goals/goal-rule';
import { modelTags } from '../goals/model-tags';
import { mayTag } from '../goals/tagging-places';
import type { GoalModel } from '../ml/goal-model';
import { questionOf } from '../payments/booking-question';
import type { GoalTaggingInput } from '../storage/postgres-goal-tagging-reads';

/** With fewer payees the model does not know what belongs to no goal. */
export const neededOtherPayees = 20;

const maxQuestions = 5000;

/** The model's tags, or `useRule` when it knows too little or does not answer. */
export async function goalTaggingOutcome(
  { ready, handTagged, untagged }: GoalTaggingInput,
  model: GoalModel,
  signal: AbortSignal,
): Promise<readonly RuleTag[] | 'useRule'> {
  const asked = untagged.filter((booking) => ready.some((goal) => mayTag(goal, booking))).slice(0, maxQuestions);
  if (asked.length === 0) return [];
  const { examples, otherPayees } = goalExamples(handTagged, untagged);
  if (otherPayees < neededOtherPayees) return 'useRule';
  const questions = asked.map((booking) => ({ id: booking.id, question: questionOf(booking) }));
  const answers = await model.ask(examples, questions, signal);
  return answers === 'unavailable' ? 'useRule' : modelTags(ready, asked, answers);
}
