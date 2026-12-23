import { z } from 'zod';
import type { PayeeExample } from '../categories/sorted-payees';
import type { ModelAnswers } from '../categories/sorting-decisions';
import type { AskedBooking } from '../payments/booking-question';
import { answersByBooking, labelledAnswers, labelsVersion, learningRequest, share } from './booking-labels';
import { callPython } from './python-call';
import { type PythonModelOptions, parsedJson } from './python-model';

export interface CategoryModel {
  /** Learns from the examples and answers for every question. The signal ends the call without an answer. */
  ask(examples: readonly PayeeExample[], questions: readonly AskedBooking[], signal: AbortSignal): Promise<ModelAnswers | 'unavailable'>;
}

export const modelDidNotAnswer = 'Automatic categories: the model did not answer, so only known payees were sorted.';

const answerTimeoutMs = 60_000;

const answerSchema = z.strictObject({
  version: z.literal(labelsVersion),
  limits: z.strictObject({ set: share.nullable(), suggest: share.nullable() }),
  answers: labelledAnswers,
});

function answersFrom(output: string, examples: readonly PayeeExample[], questions: readonly AskedBooking[]): ModelAnswers | undefined {
  const parsed = answerSchema.safeParse(parsedJson(output));
  if (!parsed.success) return undefined;
  const answers = answersByBooking(parsed.data.answers, examples, questions);
  return answers === undefined ? undefined : { limits: parsed.data.limits, answers };
}

/** The model of `ml/`, run by this interpreter for each call. Without one it never answers. */
export function pythonCategoryModel(python: string | undefined, { log, timeoutMs = answerTimeoutMs }: PythonModelOptions): CategoryModel {
  return {
    async ask(examples, questions, signal) {
      if (python === undefined) return 'unavailable';
      const input = learningRequest(examples, questions);
      const output = await callPython({ python, module: 'fylgja_ml.categories', input, timeoutMs, signal });
      const answers = output === undefined ? undefined : answersFrom(output, examples, questions);
      if (answers !== undefined) return answers;
      if (!signal.aborted) log(modelDidNotAnswer);
      return 'unavailable';
    },
  };
}
