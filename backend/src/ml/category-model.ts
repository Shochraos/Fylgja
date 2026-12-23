import { z } from 'zod';
import type { PayeeExample, Question } from '../categories/sorted-payees';
import type { ModelAnswers } from '../categories/sorting-decisions';
import { callPython } from './python-call';

export interface AskedBooking {
  readonly id: string;
  readonly question: Question;
}

export interface CategoryModel {
  /** Learns from the examples and answers for every question. The signal ends the call without an answer. */
  ask(examples: readonly PayeeExample[], questions: readonly AskedBooking[], signal: AbortSignal): Promise<ModelAnswers | 'unavailable'>;
}

export interface PythonModelOptions {
  readonly log: (line: string) => void;
  readonly timeoutMs?: number;
}

export const modelDidNotAnswer = 'Automatic categories: the model did not answer, so only known payees were sorted.';

const version = 1;

const answerTimeoutMs = 60_000;

const share = z.number().min(0).max(1);

const answerSchema = z.strictObject({
  version: z.literal(version),
  limits: z.strictObject({ set: share.nullable(), suggest: share.nullable() }),
  answers: z.array(z.strictObject({ label: z.string(), confidence: share })),
});

function requestText(examples: readonly PayeeExample[], questions: readonly AskedBooking[]): string {
  return JSON.stringify({
    version,
    examples: examples.map(({ payee, text, out, size, label, weight }) => ({ payee, text, out, size, label, weight })),
    questions: questions.map(({ question: { text, out, size } }) => ({ text, out, size })),
  });
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function answersFrom(output: string, examples: readonly PayeeExample[], questions: readonly AskedBooking[]): ModelAnswers | undefined {
  const parsed = answerSchema.safeParse(parsedJson(output));
  if (!parsed.success) return undefined;
  const { limits, answers } = parsed.data;
  const labels = new Set(examples.map(({ label }) => label));
  if (answers.length !== questions.length || !answers.every(({ label }) => labels.has(label))) return undefined;
  const byBooking = new Map<string, (typeof answers)[number]>();
  for (const [index, answer] of answers.entries()) byBooking.set(questions[index]?.id ?? '', answer);
  return { limits, answers: byBooking };
}

/** The model of `ml/`, run by this interpreter for each call. Without one it never answers. */
export function pythonCategoryModel(python: string | undefined, { log, timeoutMs = answerTimeoutMs }: PythonModelOptions): CategoryModel {
  return {
    async ask(examples, questions, signal) {
      if (python === undefined) return 'unavailable';
      const input = requestText(examples, questions);
      const output = await callPython({ python, module: 'fylgja_ml.categories', input, timeoutMs, signal });
      const answers = output === undefined ? undefined : answersFrom(output, examples, questions);
      if (answers !== undefined) return answers;
      if (!signal.aborted) log(modelDidNotAnswer);
      return 'unavailable';
    },
  };
}
