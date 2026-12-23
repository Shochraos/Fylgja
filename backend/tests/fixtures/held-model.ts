import type { PayeeExample } from '../../src/categories/sorted-payees';
import type { ModelAnswers } from '../../src/categories/sorting-decisions';
import type { CategoryModel } from '../../src/ml/category-model';
import type { AskedBooking } from '../../src/payments/booking-question';

interface Asked {
  readonly examples: readonly PayeeExample[];
  readonly questions: readonly AskedBooking[];
  /** Ends the call: the category for every question at full confidence, with both limits at 0.5. */
  readonly answer: (label: string) => void;
}

/** A model that answers when the test says so, or never. An abort ends a call as it does for the real one. */
export function heldModel(): {
  readonly model: CategoryModel;
  readonly asked: readonly Asked[];
  readonly nextCall: (count: number) => Promise<Asked>;
} {
  const asked: Asked[] = [];
  const model: CategoryModel = {
    ask(examples, questions, signal) {
      return new Promise<ModelAnswers | 'unavailable'>((resolve) => {
        signal.addEventListener('abort', () => resolve('unavailable'));
        const answer = (label: string) =>
          resolve({ limits: { set: 0.5, suggest: 0.5 }, answers: new Map(questions.map(({ id }) => [id, { label, confidence: 1 }])) });
        asked.push({ examples, questions, answer });
      });
    },
  };
  const nextCall = async (count: number): Promise<Asked> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const call = asked[count - 1];
      if (call !== undefined) return call;
      await Bun.sleep(10);
    }
    throw new Error(`the model was not asked ${count} times`);
  };
  return { model, asked, nextCall };
}
