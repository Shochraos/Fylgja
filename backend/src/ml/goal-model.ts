import { z } from 'zod';
import type { AskedBooking, LabelledAnswers, LabelledExample } from '../payments/booking-question';
import { answersByBooking, labelledAnswers, labelsVersion, learningRequest } from './booking-labels';
import { callPython } from './python-call';
import { type PythonModelOptions, parsedJson } from './python-model';

export interface GoalModel {
  /** Learns from the examples and answers for every question. The signal ends the call without an answer. */
  ask(
    examples: readonly LabelledExample[],
    questions: readonly AskedBooking[],
    signal: AbortSignal,
  ): Promise<LabelledAnswers | 'unavailable'>;
}

export const goalModelDidNotAnswer = 'Savings goals: the model did not answer, so the rule tagged the bookings.';

const answerTimeoutMs = 60_000;

const answerSchema = z.strictObject({ version: z.literal(labelsVersion), answers: labelledAnswers });

/** The model of `ml/`, run by this interpreter for each call. Without one it never answers. */
export function pythonGoalModel(python: string | undefined, { log, timeoutMs = answerTimeoutMs }: PythonModelOptions): GoalModel {
  return {
    async ask(examples, questions, signal) {
      if (python === undefined) return 'unavailable';
      const input = learningRequest(examples, questions);
      const output = await callPython({ python, module: 'fylgja_ml.goals', input, timeoutMs, signal });
      const parsed = answerSchema.safeParse(output === undefined ? undefined : parsedJson(output));
      const answers = parsed.success ? answersByBooking(parsed.data.answers, examples, questions) : undefined;
      if (answers !== undefined) return answers;
      if (!signal.aborted) log(goalModelDidNotAnswer);
      return 'unavailable';
    },
  };
}
