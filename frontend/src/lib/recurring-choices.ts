import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from './api';
import { apiError } from './api-errors';
import { forecastQueryKey } from './dashboard-reads';
import type { ReadyForecast } from './forecast-reads';

// The user's choices on the monthly payments that the forecast detected. Each
// one reads every forecast read again, so the calendar, Coming up and the
// projected cash follow it.

export type MonthlyPayment = ReadyForecast['recurring'][number];
export type RecurringChoice = MonthlyPayment['choice'];

interface ChoiceWrite {
  /** The ID of the payment. */
  readonly id: string;
  /** `null` takes the choice back. */
  readonly choice: RecurringChoice;
}

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

const choiceWriteKey = ['recurring-choice'] as const;

interface ChoiceFailure {
  /** The ID of the payment whose choice was not saved. */
  readonly id: string;
  readonly error: Error;
}

/**
 * Saves a choice, one at a time, so the later of two quick ones on a payment stays. `error` is that of the newest failed
 * write since the list opened, until a later choice on the same payment is saved.
 */
export function useChoosePayment() {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<ChoiceFailure | null>(null);
  const { mutateAsync } = useMutation({
    mutationKey: choiceWriteKey,
    scope: { id: 'recurring-choice' },
    mutationFn: async ({ id, choice }: ChoiceWrite): Promise<void> => {
      const payment = api.api.forecast.recurring[':id'];
      const response =
        choice === null ? await payment.$delete({ param: { id } }, jsonHeaders) : await payment.$put({ param: { id }, json: { choice } });
      if (response.status === 204) return;
      const error = await apiError(response);
      // Without a stored choice there is nothing to take back, which is what the user asked for.
      if (choice === null && error.reason === 'notFound') return;
      throw error;
    },
    onSuccess: (_data, { id }) => setFailure((current) => (current?.id === id ? null : current)),
    onError: (error, { id }) => setFailure({ id, error }),
    onSettled: (_data, error) => {
      const read = queryClient.invalidateQueries({ queryKey: forecastQueryKey });
      // The write stays pending until the forecast has answered with the choice; a failure shows at once.
      return error === null ? read : undefined;
    },
  });
  return { choose: mutateAsync, error: failure?.error ?? null };
}

/** `payments` with the choices still being saved in place. */
export function useShownPayments(payments: readonly MonthlyPayment[]): MonthlyPayment[] {
  const writes = useMutationState({
    filters: { mutationKey: choiceWriteKey, status: 'pending' },
    select: (mutation) => mutation.state.variables as ChoiceWrite,
  });
  const saving = new Map(writes.map(({ id, choice }) => [id, choice]));
  return payments.map((payment) => {
    const choice = saving.get(payment.id);
    return choice === undefined ? payment : { ...payment, choice };
  });
}
