import type { GoalModel } from '../../src/ml/goal-model';
import type { AskedBooking, LabelledAnswer, LabelledAnswers, LabelledExample } from '../../src/payments/booking-question';

export interface AskedGoals {
  readonly examples: readonly LabelledExample[];
  /** The IDs of the bookings asked about. */
  readonly bookingIds: readonly string[];
  /** Ends the call with an answer per booking, or without an answer. */
  readonly answer: (answerFor: ((bookingId: string) => LabelledAnswer) | 'unavailable') => void;
}

/** A model that answers when the test says so. An abort ends a call as it does for the real one. */
export function heldGoalModel(): {
  readonly model: GoalModel;
  readonly asked: readonly AskedGoals[];
  readonly nextCall: () => Promise<AskedGoals>;
} {
  const asked: AskedGoals[] = [];
  let seen = 0;
  const model: GoalModel = {
    ask(examples: readonly LabelledExample[], questions: readonly AskedBooking[], signal: AbortSignal) {
      return new Promise<LabelledAnswers | 'unavailable'>((resolve) => {
        signal.addEventListener('abort', () => resolve('unavailable'));
        const bookingIds = questions.map(({ id }) => id);
        const answer: AskedGoals['answer'] = (answerFor) =>
          resolve(answerFor === 'unavailable' ? answerFor : new Map(bookingIds.map((id) => [id, answerFor(id)])));
        asked.push({ examples, bookingIds, answer });
      });
    },
  };
  const nextCall = async (): Promise<AskedGoals> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const call = asked[seen];
      if (call !== undefined) {
        seen += 1;
        return call;
      }
      await Bun.sleep(10);
    }
    throw new Error('the model was not asked again');
  };
  return { model, asked, nextCall };
}
