import { z } from 'zod';
import { automaticTagStates, goalKinds, goalStatuses, maxTaggedBookings, tagSources } from '../goals/goal-kinds';
import { limit, pageNumber } from './read-query';

const amountMinor = z.string().regex(/^(0|-?[1-9][0-9]*)$/);

const figure = amountMinor.nullable();

const goalResponse = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(goalKinds),
  currency: z.string(),
  targetMinor: amountMinor,
  targetDay: z.iso.date().nullable(),
  startingMinor: amountMinor,
  createdDay: z.iso.date(),
  archived: z.boolean(),
  account: z.object({ id: z.string(), displayName: z.string(), source: z.enum(['bank', 'manual']) }).nullable(),
  status: z.enum(goalStatuses),
  savedMinor: figure,
  remainingMinor: figure,
  thisMonthMinor: figure,
  neededPerMonthMinor: figure,
  paceMinor: figure,
  shortfallMinor: figure,
  reachMonth: z.string().nullable(),
  planMinor: figure,
  tags: z.object({ user: z.number().int(), rule: z.number().int(), model: z.number().int() }).nullable(),
  automatic: z.enum(automaticTagStates).nullable(),
});

export const goalsResponse = z.object({ goals: z.array(goalResponse) });

export const createdGoalResponse = z.object({ id: z.string() });

export const goalTagsBody = z.strictObject({
  bookings: z.array(z.string()).min(1).max(maxTaggedBookings),
  goalId: z.guid().nullable(),
});

export const goalBookingsQuery = z.object({ limit: limit(10, 50), page: pageNumber });

export const goalBookingsResponse = z.object({
  bookings: z.array(
    z.object({
      id: z.string(),
      account: z.object({ id: z.string(), displayName: z.string() }),
      bookingDate: z.iso.date(),
      valueDate: z.iso.date(),
      amountMinor,
      currency: z.string(),
      description: z.string().nullable(),
      categoryId: z.string().nullable(),
      source: z.enum(tagSources),
    }),
  ),
  total: z.number().int(),
});

export const goalMatchResponse = z.object({ running: z.boolean(), tagged: z.number().int().nullable() });
