import { z } from 'zod';
import { eventRepeats, spendingBases } from '../forecast/forecast-types';

const amountMinor = z.string().regex(/^(0|-?[1-9][0-9]*)$/);

export const plannedEventResponse = z.object({
  id: z.string(),
  name: z.string(),
  day: z.iso.date(),
  amountMinor,
  currency: z.string(),
  repeat: z.enum(eventRepeats),
});

export const plannedEventsResponse = z.object({ events: z.array(plannedEventResponse) });

export const changedEventResponse = z.object({ event: plannedEventResponse });

export const assumptionsResponse = z.object({
  spendingBasis: z.enum(spendingBases),
  monthlyIncomeMinor: amountMinor.nullable(),
  investmentReturn: z.string(),
  cashWarningMinor: amountMinor.nullable(),
});

export const storedAssumptionsResponse = z.object({ assumptions: assumptionsResponse });
