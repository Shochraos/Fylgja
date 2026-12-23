import { z } from 'zod';
import type { AskedBooking, LabelledAnswer, LabelledAnswers, LabelledExample } from '../payments/booking-question';

/** The version of the request and of the answer. */
export const labelsVersion = 1;

export const share = z.number().min(0).max(1);

export const labelledAnswers = z.array(z.strictObject({ label: z.string(), confidence: share }));

/** What `ml/` reads: the bookings to learn from and those to answer for. */
export function learningRequest(examples: readonly LabelledExample[], questions: readonly AskedBooking[]): string {
  return JSON.stringify({
    version: labelsVersion,
    examples: examples.map(({ payee, text, out, size, label, weight }) => ({ payee, text, out, size, label, weight })),
    questions: questions.map(({ question: { text, out, size } }) => ({ text, out, size })),
  });
}

/** The answers by booking, unless one is missing or names a label that no example has. */
export function answersByBooking(
  answers: readonly LabelledAnswer[],
  examples: readonly LabelledExample[],
  questions: readonly AskedBooking[],
): LabelledAnswers | undefined {
  const labels = new Set(examples.map(({ label }) => label));
  if (answers.length !== questions.length || !answers.every(({ label }) => labels.has(label))) return undefined;
  const byBooking = new Map<string, LabelledAnswer>();
  for (const [index, answer] of answers.entries()) byBooking.set(questions[index]?.id ?? '', answer);
  return byBooking;
}
