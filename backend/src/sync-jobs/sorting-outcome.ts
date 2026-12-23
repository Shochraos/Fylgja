import { type SortedPayees, sortedPayees } from '../categories/sorted-payees';
import { type ModelAnswers, type SortingDecisions, sortingDecisions } from '../categories/sorting-decisions';
import type { SortingModel } from '../categories/sorting-kinds';
import type { CategoryModel } from '../ml/category-model';
import { type AskedBooking, questionOf } from '../payments/booking-question';
import { payeeKey } from '../payments/payment-key';
import type { SortingInput } from '../storage/postgres-sorting-reads';

const maxQuestions = 5000;

export interface SortingOutcome {
  readonly decisions: SortingDecisions;
  /** What the model could do; null when no booking was left to ask about. */
  readonly model: SortingModel | null;
}

/** The first bookings with a payee that has no known category. */
function questionsAmong(open: SortingInput['open'], payees: SortedPayees): readonly AskedBooking[] {
  const questions: AskedBooking[] = [];
  for (const booking of open) {
    if (questions.length === maxQuestions) break;
    const payee = payeeKey(booking);
    if (payee !== undefined && payees.categoryOf(payee) === undefined) questions.push({ id: booking.id, question: questionOf(booking) });
  }
  return questions;
}

function modelWith({ set, suggest }: ModelAnswers['limits']): SortingModel {
  if (set !== null) return 'sets';
  return suggest === null ? 'learning' : 'suggests';
}

/** Sorts the open bookings by known payees, and asks the model about the others once the user has sorted enough. */
export async function sortingOutcome(
  { sorted, open, transferId }: Omit<SortingInput, 'enabled'>,
  model: CategoryModel,
  signal: AbortSignal,
): Promise<SortingOutcome> {
  const payees = sortedPayees(sorted);
  const byPayeesAlone = () => sortingDecisions(open, payees, undefined, transferId);
  if (!payees.mayTrain) return { decisions: byPayeesAlone(), model: 'notEnough' };
  const questions = questionsAmong(open, payees);
  if (questions.length === 0) return { decisions: byPayeesAlone(), model: null };
  const answers = await model.ask(payees.examples, questions, signal);
  if (answers === 'unavailable') return { decisions: byPayeesAlone(), model: 'unavailable' };
  return { decisions: sortingDecisions(open, payees, answers, transferId), model: modelWith(answers.limits) };
}
